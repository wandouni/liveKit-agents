import { useCallback, useEffect, useState } from "react";
import { LIVEKIT_URL, TOKEN_SERVER, randomIdentity, randomRoomName } from "./config";
import { fetchAccessToken, fetchRooms, type RoomInfo } from "./token";
import type { ConnectionInfo } from "./App";

const IDENTITY_KEY = "ctyun-identity";
const REFRESH_MS = 5000;

function formatTime(unixSeconds: number): string {
  if (!unixSeconds) return "";
  const d = new Date(unixSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  return sameDay
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 连接前先申请麦克风权限。
 * Chrome 在未授权麦克风时只暴露 mDNS 混淆候选（*.local），而 LiveKit 服务端会忽略
 * mDNS 候选，导致首次进入时 ICE 建连超时被断开。先拿到权限后浏览器会暴露真实
 * 局域网 IP 候选，首次连接即可正常建立媒体通道。
 */
async function requestMicrophonePermission(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
  } catch {
    // 用户拒绝或设备不可用时继续，由 LiveKitRoom 再提示错误
  }
}

export default function Lobby({
  onConnect,
}: {
  onConnect: (info: ConnectionInfo) => void;
}) {
  const [identity, setIdentity] = useState(
    () => localStorage.getItem(IDENTITY_KEY) || randomIdentity(),
  );
  const [rooms, setRooms] = useState<RoomInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
  const [newRoom, setNewRoom] = useState("");
  // 固定一个建议房间名，避免每次渲染都变
  const [suggestedRoom] = useState(randomRoomName);

  const refresh = useCallback(async () => {
    try {
      const list = await fetchRooms();
      setRooms(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function join(room: string) {
    if (!room.trim() || !identity.trim()) return;
    setError(null);
    setJoining(room);
    try {
      localStorage.setItem(IDENTITY_KEY, identity);
      await requestMicrophonePermission();
      const token = await fetchAccessToken({
        tokenServer: TOKEN_SERVER,
        room: room.trim(),
        identity: identity.trim(),
      });
      onConnect({
        serverUrl: LIVEKIT_URL,
        token,
        room: room.trim(),
        identity: identity.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setJoining(null);
    }
  }

  return (
    <div className="page">
      <div className="card lobby">
        <h1>星辰语音助手</h1>

        <label>
          昵称
          <input
            value={identity}
            onChange={(e) => setIdentity(e.target.value)}
            placeholder="your-name"
          />
        </label>

        <div className="rooms-head">
          <span>全部房间</span>
          <button type="button" className="link" onClick={refresh}>
            刷新
          </button>
        </div>

        <ul className="room-list">
          {loading && <li className="hint">加载中…</li>}
          {!loading && rooms.length === 0 && (
            <li className="hint">暂无房间，在下方创建一个开始对话</li>
          )}
          {rooms.map((room) => (
            <li key={room.sid || room.name}>
              <div className="room-info">
                <span className="room-title">{room.name}</span>
                <span className="room-meta">
                  {room.num_participants} 人在线
                  {room.creation_time ? ` · ${formatTime(room.creation_time)}` : ""}
                </span>
              </div>
              <button
                type="button"
                disabled={joining !== null}
                onClick={() => join(room.name)}
              >
                {joining === room.name ? "加入中…" : "加入"}
              </button>
            </li>
          ))}
        </ul>

        <div className="new-room">
          <input
            value={newRoom}
            onChange={(e) => setNewRoom(e.target.value)}
            placeholder={`新房间名（留空自动生成 ${suggestedRoom}）`}
            onKeyDown={(e) => {
              if (e.key === "Enter") join(newRoom || suggestedRoom);
            }}
          />
          <button
            type="button"
            disabled={joining !== null}
            onClick={() => join(newRoom || suggestedRoom)}
          >
            创建并进入
          </button>
        </div>

        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}
