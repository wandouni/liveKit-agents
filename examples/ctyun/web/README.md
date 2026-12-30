# 内网前端（星辰语音助手）

纯静态浏览器客户端，连接内网自建的 LiveKit Server 与 `examples/ctyun/agent.py`。

浏览器端**不持有 API Secret**，访问令牌由 `examples/ctyun/token_server.py` 签发。

## 前置：启动 Token 服务

```bash
cd /Users/shenni/repository1/liveKit-agents
.venv/bin/python examples/ctyun/token_server.py
# Token 服务已启动: http://0.0.0.0:8090/token
```

接口：

```
GET /token?room=<房间名>&identity=<昵称>
-> {"token": "...", "room": "...", "identity": "..."}

GET /rooms
-> {"rooms": [{"name": "voice-abcd", "sid": "...", "num_participants": 2, ...}]}

GET /healthz
-> {"ok": true}
```

配置项（环境变量或 `examples/ctyun/.env`）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LIVEKIT_URL` | `ws://localhost:7880` | 查询房间列表时连接的服务端 |
| `LIVEKIT_API_KEY` | `devkey` | 签发密钥 |
| `LIVEKIT_API_SECRET` | `secret` | 签发密钥 |
| `TOKEN_SERVER_PORT` | `8090` | 监听端口 |
| `TOKEN_SERVER_ALLOW_ORIGIN` | `*` | CORS 允许来源，生产建议改成前端域名 |
| `TOKEN_TTL_HOURS` | `1` | token 有效期（小时） |

## 界面

**大厅**（未连接时）：

- 昵称输入（保存在 localStorage）
- **全部已创建房间列表**：房间名、在线人数、创建时间，每 5 秒自动刷新，点「加入」直接进入
- 新建房间：输入房间名后「创建并进入」，留空则自动生成 `voice-xxxx`

**房间**（连接后）：

- 顶部：房间名 + 助手状态（在听你说 / 思考中 / 正在回答）
- 中间：**3D 能量光球** + 在线的 agent 参与者
- 底部：麦克风开关、离开房间

## 3D 能量光球（`OrbVisualizer.tsx`）

纯 Three.js 程序化生成，**不依赖任何外部模型或网络资源**，可完全离线。

构成：

| 元素 | 实现 |
|---|---|
| 核心球体 | 2 万面 Icosahedron + 自定义着色器（3D 噪声顶点位移 + 菲涅尔边缘发光） |
| 外层线框 | 低多边形二十面体，反向缓慢旋转 |
| 环绕粒子 | 650 个点，球面分布，加色混合 |
| 地面辉光 | 程序化径向渐变精灵 |

音频驱动：

- 从 agent 的音频轨接 `AnalyserNode`（只分析，不重复播放）
- 低频能量平滑后驱动：球体脉动幅度、顶点噪声强度、辉光亮度、粒子透明度

状态与配色：

| 状态 | 配色 | 动作 |
|---|---|---|
| 正在连接 | 灰蓝 | 缓慢呼吸 |
| 在听你说 | 蓝 → 青 | 缓慢旋转 |
| 思考中 | 紫 → 淡紫 | 旋转加速 |
| 正在回答 | 翠绿 → 青 | 随音量脉动 |

布局：canvas 绝对定位**铺满整个房间页面**作为背景层，标题栏、参与者、控制条浮在其上。

尺寸自适应：球体大小按屏幕高度的比例锁定（基准 `BASE_HEIGHT = 446`），窗口或屏幕变化时，相机距离同步缩放，光球的**屏幕像素大小和位置保持不变**；粒子云与地面辉光随之铺满全屏。

性能：单个 `<canvas>`，约 2 万顶点 + 1100 粒子，桌面端稳定 60fps。

想换成真实角色模型（glTF/VRM）时，把 `OrbVisualizer` 里的核心球体替换成 `GLTFLoader` 加载的模型，并保留同样的 `level`（音量）与 `stateRef` 来驱动 blend shape / 骨骼动画即可。

## 部署地址配置

服务器地址和 Token 服务地址已内置为常量（`src/config.ts`），默认按前端所在主机推断：

| 常量 | 默认值 | 构建时覆盖 |
|---|---|---|
| `LIVEKIT_URL` | `ws://<当前主机>:7880` | `VITE_LIVEKIT_URL` |
| `TOKEN_SERVER` | `http://<当前主机>:8090/token` | `VITE_TOKEN_SERVER` |

例如部署到 nginx 并用反代：

```bash
VITE_TOKEN_SERVER=/api/token npm run build
```

## 开发调试

```bash
cd examples/ctyun/web
npm install
npm run dev
# 浏览器打开 http://localhost:5173
```

## 构建静态文件

```bash
npm run build
# 产物在 dist/，整个目录拷走即可
```

## 部署到 nginx

```nginx
server {
    listen 8080;
    root /var/www/ctyun-web;   # dist/ 的内容
    index index.html;

    # Token 服务与房间列表反代
    location /api/token {
        proxy_pass http://127.0.0.1:8090/token;
    }
    location /api/rooms {
        proxy_pass http://127.0.0.1:8090/rooms;
    }
}
```

构建时指定 `VITE_TOKEN_SERVER=/api/token`，前端会由 `/api/token` 自动推导出 `/api/rooms`。

## 目录

```
src/
  App.tsx       连接状态切换
  Lobby.tsx     大厅：房间列表、创建房间、昵称
  RoomView.tsx  房间界面：助手状态、参与者、麦克风、离开
  token.ts      请求后端签发 token / 查询房间
  config.ts     LiveKit 地址、Token 服务地址（常量）
  styles.css    样式
```

## 安全建议

- 生产环境把 `TOKEN_SERVER_ALLOW_ORIGIN` 限制为前端域名
- Token 服务只在内网监听，不要暴露到公网
- 如需鉴权，在 token 服务前面加一层内网 SSO / 网关校验
