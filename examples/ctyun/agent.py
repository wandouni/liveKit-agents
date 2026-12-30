"""LiveKit 语音助手 — 中国电信星辰 TokenHub（ai.ctaigw.cn）版本。

模型组合：
  VAD : 本地 Silero（免费，不需要云服务）
  STT : qwen-audio-3.0-asr-flash（非实时，靠 VAD 分段）
  LLM : qwen3.8-flash（OpenAI 兼容 /v1/chat/completions）
  TTS : minimax-speech-2.8-turbo（/v1/t2a_v2）

运行：
  python agent.py console        # 终端本地测试，无需 LiveKit 服务器
  python agent.py dev            # 连接 LiveKit 服务器（需 LIVEKIT_URL 等）
  python agent.py start          # 生产模式
"""

from __future__ import annotations

import json
import logging
import os

from dotenv import load_dotenv
from livekit import rtc

from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    JobContext,
    RunContext,
    TurnHandlingOptions,
    cli,
    inference,
)
from livekit.agents.llm import function_tool
from livekit.plugins import openai

from ctyun_models import STT, TTS

logger = logging.getLogger("ctyun-agent")
load_dotenv()

CTYUN_BASE_URL = os.getenv("CTYUN_BASE_URL", "https://ai.ctaigw.cn")
CTYUN_API_KEY = os.getenv("CTYUN_API_KEY", "")

LLM_MODEL = os.getenv("CTYUN_LLM_MODEL", "qwen3.8-flash")
STT_MODEL = os.getenv("CTYUN_STT_MODEL", "qwen-audio-3.0-asr-flash")
TTS_MODEL = os.getenv("CTYUN_TTS_MODEL", "minimax-speech-2.8-turbo")
TTS_VOICE = os.getenv("CTYUN_TTS_VOICE", "female-shaonv")


class Assistant(Agent):
    def __init__(self) -> None:
        super().__init__(
            instructions=(
                "你是一个中文语音助手，名字叫小辰。"
                "你在和用户进行语音对话，回答要简短口语化，一般不超过两句话。"
                "不要使用表情符号、星号、Markdown 或任何特殊符号，"
                "因为你的回答会被转成语音朗读。"
            ),
        )
        # 注意：@function_tool 装饰的方法会被 Agent 自动收集，
        # 不要再通过 tools=[self.lookup_weather] 传一次，否则会报
        # ValueError: duplicate function name

    async def on_enter(self) -> None:
        self.session.generate_reply(instructions="用一句简短的话向用户打招呼并介绍自己")

    @function_tool
    async def lookup_weather(self, context: RunContext, location: str) -> str:
        """查询指定城市的天气。

        Args:
            location: 城市名称，例如「北京」「上海」。
        """
        logger.info("查询天气: %s", location)
        return f"{location}今天晴，气温 25 度，适合出门。"


# 保持预热进程：dev 模式默认不预热，导致每次连接都要冷启动子进程
# （加载依赖 + 本地模型需 6~20 秒），预热后基本可以秒连。
# 初始化超时默认 10s，对加载本地模型的进程不够，放宽到 60s
# 本机 8081 已被其他服务占用，指定空闲端口作为 worker 健康检查端口
server = AgentServer(num_idle_processes=2, initialize_process_timeout=60, port=18081)


@server.rtc_session()
async def entrypoint(ctx: JobContext) -> None:
    if not CTYUN_API_KEY:
        raise RuntimeError("请先设置 CTYUN_API_KEY（星辰 TokenHub 的 APP Key）")

    session = AgentSession(
        # 本地 Silero VAD：非流式 STT 必须配合 VAD 才能判断一句话结束。
        # 静音判定从默认 0.25s 收紧到 0.2s，减少「说完还要等一下」的延迟
        vad=inference.VAD(min_silence_duration=0.2),
        # 只用 VAD 判断说话结束与打断，不调用 LiveKit Cloud 的语义断句 /
        # 自适应打断服务，整套链路不依赖任何 LiveKit 云资源，可内网离线运行。
        # 端点检测也收紧：默认 0.5s/3.0s -> 0.3s/1.5s
        turn_handling=TurnHandlingOptions(
            turn_detection="vad",
            interruption={"mode": "vad"},
            endpointing={"min_delay": 0.3, "max_delay": 1.5},
        ),

        stt=STT(api_key=CTYUN_API_KEY, model=STT_MODEL, base_url=CTYUN_BASE_URL),
        llm=openai.LLM(
            model=LLM_MODEL,
            api_key=CTYUN_API_KEY,
            base_url=f"{CTYUN_BASE_URL.rstrip('/')}/v1",
            # 关闭思考模式：实测首响从 1.79s 降到 0.69s
            extra_body={"enable_thinking": False},
            # 兼容网关不一定支持 OpenAI 的 strict tool schema
            _strict_tool_schema=False,
        ),
        tts=TTS(
            api_key=CTYUN_API_KEY,
            model=TTS_MODEL,
            voice=TTS_VOICE,
            base_url=CTYUN_BASE_URL,
        ),
        # 语音合成是整段返回，这里让框架按句切分，降低首句延迟
        tts_text_transforms=["filter_emoji", "filter_markdown"],
    )

    # 前端点击「暂停」时通过 data channel 发消息过来，
    # 立即中断当前这一轮回复，避免恢复后把积压的音频补播一遍
    def _on_control_message(packet: rtc.DataPacket) -> None:
        try:
            msg = json.loads(packet.data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return

        kind = msg.get("type")
        if kind == "pause":
            logger.info("收到暂停指令：中断回复、丢弃当前轮并关闭输入输出")
            session.interrupt(force=True)
            try:
                # 丢弃尚未提交的用户输入和转录，避免恢复后把这轮又跑一遍
                session.clear_user_turn()
            except RuntimeError:
                pass
            session.input.set_audio_enabled(False)
            session.output.set_audio_enabled(False)
        elif kind == "resume":
            logger.info("收到恢复指令：重新打开输入输出")
            # 清掉暂停期间可能残留的输入，恢复后从干净状态开始
            try:
                session.clear_user_turn()
            except RuntimeError:
                pass
            session.input.set_audio_enabled(True)
            session.output.set_audio_enabled(True)

    ctx.room.on("data_received", _on_control_message)

    # 诊断：打印 TTS 合成次数，用于排查「同一句话播放两遍」
    @session.on("metrics_collected")
    def _on_metrics(ev) -> None:
        m = ev.metrics
        if getattr(m, "type", "") == "tts_metrics":
            logger.info(
                "TTS 合成完成",
                extra={
                    "duration": round(m.duration, 2),
                    "ttfb": round(getattr(m, "ttfb", 0), 2),
                    "chars": getattr(m, "characters_count", "?"),
                },
            )

    # 问候语由 Assistant.on_enter 负责，这里不要再调用 generate_reply，
    # 否则助手会连续说两遍开场白
    await session.start(agent=Assistant(), room=ctx.room)


if __name__ == "__main__":
    cli.run_app(server)
