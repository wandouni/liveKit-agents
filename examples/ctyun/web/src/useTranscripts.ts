import { useEffect, useState } from "react";
import { useRoomContext } from "@livekit/components-react";
import {
  RoomEvent,
  type Participant,
  type TranscriptionSegment,
} from "livekit-client";

export interface TranscriptLine {
  id: string;
  identity: string;
  text: string;
  final: boolean;
  /** 判定为助手（agent 的身份以 agent- 开头） */
  isAgent: boolean;
  at: number;
}

const MAX_LINES = 30;

/** 订阅房间内的语音转录（用户 + 助手），返回按时间排列的最后若干条 */
export function useTranscripts(): TranscriptLine[] {
  const room = useRoomContext();
  const [lines, setLines] = useState<TranscriptLine[]>([]);

  useEffect(() => {
    const handle = (segments: TranscriptionSegment[], participant?: Participant) => {
      const identity = participant?.identity ?? "unknown";
      const isAgent = identity.startsWith("agent-");
      const now = Date.now();

      setLines((prev) => {
        const next = [...prev];
        for (const seg of segments) {
          if (!seg.text || !seg.text.trim()) continue;
          const item: TranscriptLine = {
            id: seg.id,
            identity,
            text: seg.text,
            final: seg.final,
            isAgent,
            at: now,
          };

          // 同一段落更新（interim -> final）
          const idx = next.findIndex((l) => l.id === seg.id);
          if (idx >= 0) {
            next[idx] = item;
            continue;
          }

          // 去重：agent 可能同时发布新旧两套转录，导致同文本重复到达
          const duplicated = next.some(
            (l) =>
              l.identity === identity &&
              l.text.trim() === seg.text.trim() &&
              now - l.at < 4000,
          );
          if (duplicated) continue;

          next.push(item);
        }
        return next.slice(-MAX_LINES);
      });
    };

    room.on(RoomEvent.TranscriptionReceived, handle);
    return () => {
      room.off(RoomEvent.TranscriptionReceived, handle);
    };
  }, [room]);

  return lines;
}
