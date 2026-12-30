"""不依赖 LiveKit 服务器的冒烟测试：验证 STT / TTS 适配器能正常调用星辰 TokenHub。

用法：
    .venv/bin/python examples/ctyun/smoke_test.py [音频文件路径]

不传音频时使用 examples/ctyun/test_audio.wav（若不存在会用 macOS `say` 现场生成）。
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import tempfile
import wave

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import utils

from ctyun_models import STT, TTS

load_dotenv()


def _load_wav(path: str) -> rtc.AudioFrame:
    with wave.open(path, "rb") as w:
        assert w.getnchannels() == 1, "请提供单声道 WAV"
        sample_rate = w.getframerate()
        samples = w.getnframes()
        data = w.readframes(samples)
    return rtc.AudioFrame(
        data=data,
        sample_rate=sample_rate,
        num_channels=1,
        samples_per_channel=samples,
    )


def _ensure_audio(arg: str | None) -> str:
    if arg:
        return arg
    default = os.path.join(os.path.dirname(__file__), "test_audio.wav")
    if os.path.exists(default):
        return default
    aiff = tempfile.mktemp(suffix=".aiff")
    wav = tempfile.mktemp(suffix=".wav")
    subprocess.run(
        ["say", "-o", aiff, "你好，今天北京天气怎么样"], check=True
    )
    subprocess.run(
        ["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav],
        check=True,
    )
    return wav


async def main() -> None:
    api_key = os.environ.get("CTYUN_API_KEY")
    if not api_key:
        raise SystemExit("缺少 CTYUN_API_KEY，请先配置 examples/ctyun/.env")

    wav_path = _ensure_audio(sys.argv[1] if len(sys.argv) > 1 else None)
    print(f"[1/2] STT 测试，音频: {wav_path}")

    # 脱离 Agent worker 运行时，需要手动开启 http context
    async with utils.http_context.open():
        recognizer = STT()
        frame = _load_wav(wav_path)
        event = await recognizer.recognize(frame)
        text = event.alternatives[0].text if event.alternatives else ""
        print(f"     识别结果: {text!r}")

        print("[2/2] TTS 测试")
        synthesizer = TTS()
        total = 0
        async for audio in synthesizer.synthesize("你好，我是小辰，很高兴认识你。"):
            total += len(audio.frame.data)
        print(f"     合成音频字节数: {total}")

    if not text:
        raise SystemExit("STT 返回空文本，检查模型权限")
    if total == 0:
        raise SystemExit("TTS 没有返回音频")
    print("全部通过 ✅")


if __name__ == "__main__":
    asyncio.run(main())
