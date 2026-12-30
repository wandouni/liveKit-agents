import { useState } from "react";
import { LiveKitRoom } from "@livekit/components-react";
import Lobby from "./Lobby";
import RoomView from "./RoomView";

export interface ConnectionInfo {
  serverUrl: string;
  token: string;
  room: string;
  identity: string;
}

export default function App() {
  const [conn, setConn] = useState<ConnectionInfo | null>(null);

  if (!conn) {
    return <Lobby onConnect={setConn} />;
  }

  return (
    <LiveKitRoom
      serverUrl={conn.serverUrl}
      token={conn.token}
      connect
      audio
      video={false}
      onDisconnected={() => setConn(null)}
      className="room"
    >
      <RoomView room={conn.room} />
    </LiveKitRoom>
  );
}
