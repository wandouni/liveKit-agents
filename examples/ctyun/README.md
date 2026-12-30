# 中国电信星辰 TokenHub 接入示例

把 LiveKit Agents 的三个模型位替换成中国电信星辰 TokenHub（`ai.ctaigw.cn`）上已有的模型。

## 模型对应关系

| LiveKit 角色 | 模型 | 接口 | 适配方式 |
|---|---|---|---|
| `llm` | `qwen3.8-flash` | `POST /v1/chat/completions`（OpenAI 兼容） | 直接用 `livekit.plugins.openai.LLM` |
| `stt` | `qwen-audio-3.0-asr-flash` | `POST /v1/services/aigc/multimodal-generation/generation` | 本目录 `ctyun_models.STT` |
| `tts` | `minimax-speech-2.8-turbo` | `POST /v1/t2a_v2`（hex PCM） | 本目录 `ctyun_models.TTS` |
| `vad` | 本地 Silero | 本地运行 | `inference.VAD()`，不产生云费用 |

可选替换（都没有 API 权限差异，改 `.env` 即可）：

- LLM：`deepseek-v4.1-flash`、`glm-5.3-flash`、`hy4-flash`、`qwen3.8-flash`
- TTS：`minimax-speech-2.8-hd`（音质优先）、`minimax-speech-2.8-turbo`（延迟优先）

## 配置

`.env` 已写好，关键变量：

```bash
CTYUN_BASE_URL=https://ai.ctaigw.cn
CTYUN_API_KEY=<APP Key>
CTYUN_LLM_MODEL=qwen3.8-flash
CTYUN_STT_MODEL=qwen-audio-3.0-asr-flash
CTYUN_TTS_MODEL=minimax-speech-2.8-turbo
CTYUN_TTS_VOICE=female-shaonv
```

## 运行

### 方式一：本地终端试听（最简单）

```bash
.venv/bin/python examples/ctyun/agent.py console
```

不需要 LiveKit 服务器，直接用本机麦克风和音箱。

### 方式二：本地全栈（LiveKit Server + Agent）

```bash
# 一键启动：Docker 起 LiveKit Server，再启动 agent
./examples/ctyun/run_local.sh
```

然后浏览器打开 <https://agents-playground.livekit.io/>，填入：

| 字段 | 值 |
|---|---|
| Server URL | `ws://localhost:7880` |
| API Key | `devkey` |
| API Secret | `secret` |

点 Connect，选一个房间即可开始对话。

手动分步启动：

```bash
# 1. LiveKit Server（dev 模式，固定 devkey/secret）
docker run -d --name livekit-server \
  -p 7880:7880 -p 7881:7881 -p 7882:7882/udp \
  livekit/livekit-server --dev --bind 0.0.0.0

# 2. Token 签发服务（前端用它换 token，端口 8090）
.venv/bin/python examples/ctyun/token_server.py &

# 3. Agent
LIVEKIT_URL=ws://localhost:7880 \
LIVEKIT_API_KEY=devkey \
LIVEKIT_API_SECRET=secret \
.venv/bin/python examples/ctyun/agent.py dev
```

> 注意：当前版本的 Python CLI 已移除进程内热重载，改代码后需要手动重启 agent。
> 热重载需要 LiveKit CLI 的 `lk agent dev`（`brew install livekit-cli`）。
```

停止：

```bash
docker rm -f livekit-server     # 停 server
# agent 在前台，Ctrl+C 即可
```

### 方式三：连接 LiveKit Cloud

在 <https://cloud.livekit.io> 创建项目，把 `<wss-url>`、API Key、Secret 填进 `.env`，然后：

```bash
.venv/bin/python examples/ctyun/agent.py dev
```

### 方式四：生产部署

```bash
.venv/bin/python examples/ctyun/agent.py start
```

`start` 模式关闭热重载、启用生产优化；多实例部署时每个进程都会向 LiveKit Server 注册，由 server 分发任务。

### 三种模式的区别

| 模式 | 用途 | 需要 LiveKit Server | 热重载 |
|---|---|---|---|
| `console` | 本机试听调试 | 否 | 否 |
| `dev` | 开发联调 | 是 | 需 `lk agent dev` |
| `start` | 生产运行 | 是 | 否 |

## 内网离线部署

本示例在设计上不依赖 LiveKit Cloud：

- `turn_detection="vad"`：只用本地 Silero VAD 判断说话结束，不调用云端语义断句
- `interruption={"mode": "vad"}`：打断判断也走本地 VAD，不调用云端自适应打断
- VAD 模型随 `livekit-local-inference` 包一起安装，本地运行
- LLM / STT / TTS 全部直连 `ai.ctaigw.cn`（内网可达即可）

前端见 [`web/`](./web/)，是纯静态 React 页面，构建后可直接部署到内网静态服务器。

离线部署需要提前准备好的东西：

```bash
# 有网机器上
uv pip download -r requirements.txt -d offline/wheels/   # Python 依赖
docker save livekit/livekit-server:latest -o offline/livekit-server.tar  # 镜像

# 内网机器上
pip install --no-index --find-links=offline/wheels/ ...
docker load -i offline/livekit-server.tar
```

前端也需要内网化：`agents-playground.livekit.io` 是公网页面，内网需自建 React 前端（`@livekit/components-react`）或部署 playground 源码。

## 已验证事项

- `qwen3.8-flash`：普通对话、流式输出、function calling（工具调用）均正常
- `qwen-audio-3.0-asr-flash`：上传 WAV 能正确返回中文文本与时间戳
- `minimax-speech-2.8-turbo`：返回有效 PCM 音频，`/v1/t2a_v2` 也支持 `stream: true` 的 SSE 流式返回

## 延迟优化

已做的优化（实测）：

| 优化项 | 配置 | 效果 |
|---|---|---|
| 关闭 LLM 思考模式 | `extra_body={"enable_thinking": False}` | 首响 1.79s → 0.69s（-1.1s） |
| TTS 改为 SSE 流式 | `stream: true` + 边收边推 | 首包 0.96s → 0.63s（-0.33s） |
| VAD 静音判定收紧 | `min_silence_duration=0.2` | -0.05s |
| 端点检测收紧 | `endpointing={"min_delay": 0.3, "max_delay": 1.5}` | -0.2s |

实测「用户说完 → 助手开口」：约 2.9–3.0 秒（含工具调用时约 4.2 秒）。

连接速度：

```python
# 保持 2 个常驻预热进程
server = AgentServer(num_idle_processes=2)
```

dev 模式默认预热数为 0，每次连接都要冷启动子进程（加载依赖和本地模型 6~20 秒）。
开启预热后，实测「点击进入 → 助手就绪」从 **10.5 秒降到 3.2 秒**。预热进程会常驻占用内存，按机器资源调整数量。

暂停中断：

前端点「暂停」时通过 LiveKit data channel 发送 `{"type":"pause"}`，agent 收到后调用
`session.interrupt(force=True)` 立即中断当前回复，避免恢复后把积压音频补播一遍。

剩余瓶颈是**非实时 STT**：必须等用户说完、上传整段音频、识别完成后才能进入 LLM，这一步约 1–1.5 秒。
若要进一步降到 1.5 秒以内，需要换成流式 ASR（天翼 AI 开放平台的实时语音识别，算法编码 `8005200063`），属于另一套 WebSocket 接口和凭证体系。

## 已知限制

1. **STT 是非实时接口**。它要求先拿到完整音频再识别，所以必须靠 VAD 切分句子；用户说完话后才开始识别，端到端延迟比 Deepgram 这类流式 STT 多约 0.5–1.5 秒。
2. **TTS 是整段合成**。框架会用 `StreamAdapter` 按句切分，首句延迟取决于第一句话的长度。
3. **工具调用需要保持 `_strict_tool_schema=False`**，兼容网关通常不接受 OpenAI 的 strict schema。
4. 若要把延迟压到最低，可以改用天翼 AI 开放平台的实时语音识别（算法编码 `8005200063`，WebSocket）和实时语音合成（`2202094`），那两套接口需要另写流式适配器。
