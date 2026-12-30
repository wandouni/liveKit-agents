"""LiveKit 模型适配器：中国电信星辰 TokenHub（ai.ctaigw.cn）。

该网关提供 OpenAI 兼容的文本接口，但语音接口不是 OpenAI 协议，因此这里
为 LiveKit 封装了两个适配器：

- STT：qwen-audio-3.0-asr-flash
  POST /v1/services/aigc/multimodal-generation/generation
  非实时接口。LiveKit 侧以「VAD 分段 + 整段识别」方式工作，因此
  AgentSession 必须配置 VAD（本项目的 agent.py 使用本地 Silero）。

- TTS：minimax-speech-2.8-turbo / minimax-speech-2.8-hd
  POST /v1/t2a_v2，返回 hex 编码的 PCM 音频。

LLM 直接使用 livekit.plugins.openai.LLM 指向本网关，无需适配器。
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
from dataclasses import dataclass

import aiohttp

from livekit import rtc
from livekit.agents import (
    APIConnectionError,
    APIConnectOptions,
    APIStatusError,
    APITimeoutError,
    LanguageCode,
    stt,
    tts,
    utils,
)
from livekit.agents.types import DEFAULT_API_CONNECT_OPTIONS, NOT_GIVEN, NotGivenOr
from livekit.agents.utils import is_given

DEFAULT_BASE_URL = "https://ai.ctaigw.cn"
DEFAULT_STT_MODEL = "qwen-audio-3.0-asr-flash"
DEFAULT_TTS_MODEL = "minimax-speech-2.8-turbo"
DEFAULT_TTS_VOICE = "female-shaonv"
DEFAULT_SAMPLE_RATE = 24000

_STT_PATH = "/v1/services/aigc/multimodal-generation/generation"
_TTS_PATH = "/v1/t2a_v2"


@dataclass
class _STTOptions:
    model: str
    base_url: str
    api_key: str


@dataclass
class _TTSOptions:
    model: str
    voice: str
    speed: float
    sample_rate: int
    base_url: str
    api_key: str


class STT(stt.STT):
    """星辰 TokenHub 非实时语音识别（qwen-audio-3.0-asr-flash）。

    非流式：必须配合 VAD 使用，否则 AgentSession 无法判断一句话何时结束。
    """

    def __init__(
        self,
        *,
        api_key: NotGivenOr[str] = NOT_GIVEN,
        model: str = DEFAULT_STT_MODEL,
        base_url: str = DEFAULT_BASE_URL,
        language: str = "zh",
        http_session: aiohttp.ClientSession | None = None,
    ) -> None:
        super().__init__(
            capabilities=stt.STTCapabilities(
                streaming=False,
                interim_results=False,
                offline_recognize=True,
            )
        )
        resolved_key = api_key if is_given(api_key) else os.environ.get("CTYUN_API_KEY")
        if not resolved_key:
            raise ValueError(
                "星辰 TokenHub API Key 未配置：传 api_key 或设置 CTYUN_API_KEY 环境变量"
            )

        self._opts = _STTOptions(
            model=model,
            base_url=base_url.rstrip("/"),
            api_key=resolved_key,
        )
        self._language = language
        self._session = http_session

    @property
    def model(self) -> str:
        return self._opts.model

    @property
    def provider(self) -> str:
        return "ctyun"

    def _ensure_session(self) -> aiohttp.ClientSession:
        if self._session is None:
            self._session = utils.http_context.http_session()
        return self._session

    async def _recognize_impl(
        self,
        buffer: stt.AudioBuffer,
        *,
        language: NotGivenOr[str] = NOT_GIVEN,
        conn_options: APIConnectOptions,
    ) -> stt.SpeechEvent:
        frame = rtc.combine_audio_frames(buffer)
        wav_bytes = frame.to_wav_bytes()
        audio_uri = "data:audio/wav;base64," + base64.b64encode(wav_bytes).decode()

        payload = {
            "model": self._opts.model,
            "input": {
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "input_audio", "input_audio": {"data": audio_uri}}
                        ],
                    }
                ]
            },
            "parameters": {
                "format": "wav",
                "sample_rate": str(frame.sample_rate),
            },
        }

        try:
            async with self._ensure_session().post(
                f"{self._opts.base_url}{_STT_PATH}",
                json=payload,
                headers={
                    "Authorization": f"Bearer {self._opts.api_key}",
                    "X-DashScope-SSE": "disable",
                },
                timeout=aiohttp.ClientTimeout(
                    total=30, sock_connect=conn_options.timeout
                ),
            ) as resp:
                if resp.status != 200:
                    body = await resp.text()
                    raise APIStatusError(
                        message=f"星辰 ASR 请求失败: {body[:300]}",
                        status_code=resp.status,
                        request_id=None,
                        body=body,
                    )
                data = await resp.json()
        except asyncio.TimeoutError:
            raise APITimeoutError() from None
        except aiohttp.ClientError as e:
            raise APIConnectionError() from e
        except APIStatusError:
            raise

        output = data.get("output") or {}
        sentence = output.get("sentence") or {}
        text = (output.get("text") or sentence.get("text") or "").strip()

        lang_hint = language if is_given(language) else self._language
        begin_s = float(sentence.get("begin_time", 0)) / 1000.0
        end_s = float(sentence.get("end_time", 0)) / 1000.0

        return stt.SpeechEvent(
            type=stt.SpeechEventType.FINAL_TRANSCRIPT,
            request_id=str(data.get("request_id", "")),
            alternatives=[
                stt.SpeechData(
                    language=LanguageCode(lang_hint),
                    text=text,
                    start_time=begin_s,
                    end_time=end_s,
                    confidence=1.0,
                )
            ],
        )


class TTS(tts.TTS):
    """星辰 TokenHub 上的 MiniMax 语音合成（/v1/t2a_v2）。

    非流式（一次性返回整段音频），LiveKit 会自动用 StreamAdapter 按句切分合成。
    """

    def __init__(
        self,
        *,
        api_key: NotGivenOr[str] = NOT_GIVEN,
        model: str = DEFAULT_TTS_MODEL,
        voice: str = DEFAULT_TTS_VOICE,
        speed: float = 1.0,
        sample_rate: int = DEFAULT_SAMPLE_RATE,
        base_url: str = DEFAULT_BASE_URL,
        http_session: aiohttp.ClientSession | None = None,
    ) -> None:
        super().__init__(
            capabilities=tts.TTSCapabilities(streaming=False),
            sample_rate=sample_rate,
            num_channels=1,
        )
        resolved_key = api_key if is_given(api_key) else os.environ.get("CTYUN_API_KEY")
        if not resolved_key:
            raise ValueError(
                "星辰 TokenHub API Key 未配置：传 api_key 或设置 CTYUN_API_KEY 环境变量"
            )

        self._opts = _TTSOptions(
            model=model,
            voice=voice,
            speed=speed,
            sample_rate=sample_rate,
            base_url=base_url.rstrip("/"),
            api_key=resolved_key,
        )
        self._session = http_session

    @property
    def model(self) -> str:
        return self._opts.model

    @property
    def provider(self) -> str:
        return "ctyun"

    def _ensure_session(self) -> aiohttp.ClientSession:
        if self._session is None:
            self._session = utils.http_context.http_session()
        return self._session

    def synthesize(
        self, text: str, *, conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS
    ) -> tts.ChunkedStream:
        return ChunkedStream(tts=self, input_text=text, conn_options=conn_options)

    async def aclose(self) -> None:
        pass


class ChunkedStream(tts.ChunkedStream):
    def __init__(
        self, *, tts: TTS, input_text: str, conn_options: APIConnectOptions
    ) -> None:
        super().__init__(tts=tts, input_text=input_text, conn_options=conn_options)
        self._tts: TTS = tts
        self._opts = tts._opts

    async def _run(self, output_emitter: tts.AudioEmitter) -> None:
        payload = {
            "model": self._opts.model,
            "text": self._input_text,
            # 流式返回：边合成边推送音频，首包更快
            "stream": True,
            "voice_setting": {
                "voice_id": self._opts.voice,
                "speed": self._opts.speed,
                "vol": 1.0,
                "pitch": 0,
            },
            "audio_setting": {
                "sample_rate": self._opts.sample_rate,
                "format": "pcm",
                "channel": 1,
            },
        }

        got_audio = False

        try:
            async with self._tts._ensure_session().post(
                f"{self._opts.base_url}{_TTS_PATH}",
                json=payload,
                headers={"Authorization": f"Bearer {self._opts.api_key}"},
                timeout=aiohttp.ClientTimeout(
                    total=60, sock_connect=self._conn_options.timeout
                ),
            ) as resp:
                if resp.status != 200:
                    body = await resp.text()
                    raise APIStatusError(
                        message=f"星辰 TTS 请求失败: {body[:300]}",
                        status_code=resp.status,
                        request_id=None,
                        body=body,
                    )

                output_emitter.initialize(
                    request_id=utils.shortuuid(),
                    sample_rate=self._opts.sample_rate,
                    num_channels=1,
                    mime_type="audio/pcm",
                )

                # 手动缓冲解析 SSE：单个事件可能超过 aiohttp 的默认行长度上限
                # （部分回复音频整段放在一个 data 行里，hex 后可达数百 KB）
                #
                # 注意：MiniMax 流式接口的最后一个事件（status=2）会把整段音频
                # 再完整发一遍。必须先推增量块、丢弃这个重复的收尾包，
                # 否则听感就是同一句话说完又被完整念了一遍。
                buffer = b""
                final_audio: bytes | None = None
                streamed = False

                async for chunk in resp.content.iter_any():
                    buffer += chunk
                    while b"\n" in buffer:
                        raw_line, buffer = buffer.split(b"\n", 1)
                        line = raw_line.strip()
                        if not line.startswith(b"data:"):
                            continue
                        body = line[5:].strip()
                        if not body or body == b"[DONE]":
                            continue
                        try:
                            event = json.loads(body)
                        except (json.JSONDecodeError, UnicodeDecodeError):
                            continue

                        base_resp = event.get("base_resp") or {}
                        if base_resp.get("status_code") not in (0, None):
                            raise APIStatusError(
                                message=f"星辰 TTS 返回错误: {base_resp.get('status_msg')}",
                                status_code=500,
                                request_id=None,
                                body=str(base_resp),
                            )

                        data = event.get("data") or {}
                        audio_hex = data.get("audio") or ""
                        if not audio_hex:
                            continue

                        pcm = bytes.fromhex(audio_hex)
                        if data.get("status") == 2:
                            # 收尾包，暂存备用（只有没有增量块时才需要它）
                            final_audio = pcm
                        else:
                            output_emitter.push(pcm)
                            streamed = True

                if not streamed and final_audio:
                    # 极短文本可能没有增量块，只有收尾包，此时才使用它
                    output_emitter.push(final_audio)
                    got_audio = True
                elif streamed:
                    got_audio = True

                if not got_audio:
                    raise APIStatusError(
                        message="星辰 TTS 流式返回空音频",
                        status_code=500,
                        request_id=None,
                        body=None,
                    )

                output_emitter.flush()
        except asyncio.TimeoutError:
            raise APITimeoutError() from None
        except aiohttp.ClientError as e:
            raise APIConnectionError() from e
        except APIStatusError:
            raise
