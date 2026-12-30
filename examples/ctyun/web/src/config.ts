// 部署相关的固定配置。
// 默认按「前端所在主机的 7880 端口」推断 LiveKit 地址，
// 如需自定义，构建前设置环境变量：
//   VITE_LIVEKIT_URL=wss://livekit.example.com
//   VITE_TOKEN_SERVER=/api/token
const wsProto = window.location.protocol === "https:" ? "wss" : "ws";

export const LIVEKIT_URL =
  (import.meta.env.VITE_LIVEKIT_URL as string | undefined) ??
  `${wsProto}://${window.location.hostname}:7880`;

export const TOKEN_SERVER =
  (import.meta.env.VITE_TOKEN_SERVER as string | undefined) ??
  `http://${window.location.hostname}:8090/token`;

export function randomRoomName(): string {
  return `voice-${Math.random().toString(36).slice(2, 6)}`;
}

export function randomIdentity(): string {
  return `user-${Math.random().toString(36).slice(2, 8)}`;
}
