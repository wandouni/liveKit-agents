import { useState } from "react";
import {
  DisconnectButton,
  RoomAudioRenderer,
  TrackToggle,
  useLocalParticipant,
  useRoomContext,
  useTracks,
  useVoiceAssistant,
} from "@livekit/components-react";
import { Track } from "livekit-client";
import OrbVisualizer from "./OrbVisualizer";
import { useTranscripts } from "./useTranscripts";

const AGENT_DISPLAY_NAME = "星辰助手";
const MAX_VISIBLE_LINES = 3;

const STATE_LABELS: Record<string, string> = {
  connecting: "正在连接…",
  initializing: "助手初始化中…",
  listening: "在听你说",
  thinking: "思考中…",
  speaking: "正在回答",
  disconnected: "已断开",
  failed: "连接失败",
};

export default function RoomView({ room }: { room: string }) {
  const { state, audioTrack } = useVoiceAssistant();
  const { localParticipant } = useLocalParticipant();
  const lkRoom = useRoomContext();
  const [paused, setPaused] = useState(false);

  // 本机麦克风轨：用于在你说话时也驱动光球动效
  const micTracks = useTracks([Track.Source.Microphone]);
  const micStreamTrack =
    micTracks.find((t) => t.participant.isLocal)?.publication?.track
      ?.mediaStreamTrack ?? null;

  const lines = useTranscripts();
  const visibleLines = lines.slice(-MAX_VISIBLE_LINES);

  // 暂停：关闭麦克风（助手收不到输入）+ 停止播放助手音频；
  // 同时通知 agent 中断当前回复，避免恢复后补播积压音频（听起来像说了两遍）
  async function togglePause() {
    const next = !paused;
    setPaused(next);

    try {
      await lkRoom.localParticipant.publishData(
        new TextEncoder().encode(
          JSON.stringify({ type: next ? "pause" : "resume" }),
        ),
        { reliable: true, topic: "control" },
      );
    } catch {
      // 通知失败不影响本地暂停
    }

    try {
      await localParticipant.setMicrophoneEnabled(!next);
    } catch {
      // 设备不可用时忽略，暂停状态仍然生效
    }
  }

  const displayState = paused ? "paused" : state;
  const stateLabel = paused ? "已暂停" : (STATE_LABELS[state] ?? state);

  return (
    <div className="room-view">
      {/* 保持挂载：暂停时由 agent 端关闭输出，避免反复挂载播放器导致重复播放 */}
      <RoomAudioRenderer />

      {/* 3D 场景铺满整个页面，作为背景层 */}
      <OrbVisualizer
        state={paused ? "connecting" : state}
        audioTrack={audioTrack}
        micStreamTrack={paused ? null : micStreamTrack}
      />

      <header className="room-header">
        <span className="room-name">房间：{room}</span>
        <div className="header-actions">
          <span className="agent-name">{AGENT_DISPLAY_NAME}</span>
          <button
            type="button"
            className={`pause-btn ${paused ? "pause-btn-active" : ""}`}
            onClick={togglePause}
          >
            {paused ? "继续对话" : "暂停"}
          </button>
          <TrackToggle source={Track.Source.Microphone} showIcon />
          <DisconnectButton>离开房间</DisconnectButton>
        </div>
      </header>

      <main className="stage">
        <div className={`state state-${displayState}`}>
          {(displayState === "connecting" || displayState === "initializing") && (
            <span className="state-spinner" aria-hidden="true" />
          )}
          {stateLabel}
        </div>

        <div className="transcript">
          {visibleLines.length === 0 && (
            <div className="bubble bubble-hint">
              开始说话，和{AGENT_DISPLAY_NAME}聊聊吧
            </div>
          )}
          {visibleLines.map((line) => (
            <div
              key={line.id}
              className={[
                "bubble",
                line.isAgent ? "bubble-agent" : "bubble-user",
                line.final ? "" : "bubble-interim",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span className="bubble-who">
                {line.isAgent ? AGENT_DISPLAY_NAME : "你"}
              </span>
              <span className="bubble-text">{line.text}</span>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
