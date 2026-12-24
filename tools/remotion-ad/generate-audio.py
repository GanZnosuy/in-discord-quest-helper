#!/usr/bin/env python3
"""
Generate a 15.0s Spotify-style Vietnamese ad audio track:
  1. Synthesize each sentence via Google Translate Vietnamese TTS (HTTP MP3, zero extra deps).
  2. Concatenate via ffmpeg concat demuxer and auto-fit inside 13.8s using atempo if needed.
  3. Apply crisp vocal EQ + gentle compression (Spotify host polish).
  4. Mix narration (delayed 0.45s) over a warm 15.0s chill synth chord bed and normalize to stereo MP3.
"""
import json
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

SENTENCES = [
    "Bạn vừa chạm nhịp quảng cáo.",
    "Chỉ hai mươi chín nghìn đồng, mở khóa Quest Helper Pro.",
    "Cày không giới hạn mỗi ngày, tự động mốc bảy trăm Orbs.",
    "Có lá chắn chống khóa bận rộn, và tắt sạch quảng cáo này.",
    "Nâng cấp Pro ngay nhé!",
]
TARGET_SEC = 15.0
MAX_VOICE_SEC = 13.8


def probe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            str(path),
        ],
        text=True,
    )
    return float(json.loads(out)["format"]["duration"])


def synth_sentence(text: str, out_path: Path, attempts: int = 3) -> None:
    encoded = urllib.parse.quote(text)
    url = f"https://translate.google.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q={encoded}"
    last_err = None
    for i in range(attempts):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = resp.read()
                if len(data) < 512:
                    raise RuntimeError(f"Short TTS response ({len(data)} bytes)")
                out_path.write_bytes(data)
                return
        except Exception as exc:
            last_err = exc
            time.sleep(0.6 * (i + 1))
    raise last_err if last_err else RuntimeError(f"TTS failed for: {text}")


def main() -> None:
    out_mp3 = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path("ad-audio.mp3").resolve()
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    voice_raw = out_mp3.parent / "_voice_tmp.mp3"
    bed_raw = out_mp3.parent / "_bed_tmp.wav"
    concat_txt = out_mp3.parent / "_concat.txt"
    part_files: list[Path] = []

    try:
        for idx, line in enumerate(SENTENCES):
            part = out_mp3.parent / f"_vo_part_{idx}.mp3"
            synth_sentence(line, part)
            part_files.append(part)
            print(f"  part {idx + 1}/{len(SENTENCES)}: {probe_duration(part):.2f}s - {line}")

        concat_txt.write_text(
            "\n".join(f"file '{p.as_posix()}'" for p in part_files) + "\n",
            encoding="utf-8",
        )
        subprocess.check_call(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_txt),
                "-c",
                "copy",
                str(voice_raw),
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    finally:
        concat_txt.unlink(missing_ok=True)
        for p in part_files:
            p.unlink(missing_ok=True)

    dur = probe_duration(voice_raw)
    tempo_filter = ""
    factor = 1.0
    if dur > MAX_VOICE_SEC:
        factor = min(1.6, max(1.0, dur / 13.5))
        tempo_filter = f"atempo={factor:.3f},"
    print(f"Synthesized voice (vi-GTTS): {dur:.2f}s" + (f" (atempo={factor:.3f})" if tempo_filter else ""))

    # Warm Spotify-ad chill chord bed: gentle Cmaj7 -> Am7 -> Fmaj7 -> G6 pads + soft pulse
    bed_expr = (
        "0.11*sin(2*PI*261.63*t)*between(t,0,4)*exp(-0.18*mod(t,4))"
        "+0.08*sin(2*PI*329.63*t)*between(t,0,4)"
        "+0.07*sin(2*PI*392.00*t)*between(t,0,4)"
        "+0.06*sin(2*PI*493.88*t)*between(t,0,4)"
        "+0.11*sin(2*PI*220.00*t)*between(t,4,8)*exp(-0.18*mod(t-4,4))"
        "+0.08*sin(2*PI*261.63*t)*between(t,4,8)"
        "+0.07*sin(2*PI*329.63*t)*between(t,4,8)"
        "+0.06*sin(2*PI*392.00*t)*between(t,4,8)"
        "+0.11*sin(2*PI*174.61*t)*between(t,8,12)*exp(-0.18*mod(t-8,4))"
        "+0.08*sin(2*PI*220.00*t)*between(t,8,12)"
        "+0.07*sin(2*PI*261.63*t)*between(t,8,12)"
        "+0.06*sin(2*PI*329.63*t)*between(t,8,12)"
        "+0.11*sin(2*PI*196.00*t)*between(t,12,15)*exp(-0.18*mod(t-12,3))"
        "+0.08*sin(2*PI*246.94*t)*between(t,12,15)"
        "+0.07*sin(2*PI*293.66*t)*between(t,12,15)"
        "+0.06*sin(2*PI*329.63*t)*between(t,12,15)"
        "+0.10*sin(2*PI*880.00*t)*exp(-6*t)*between(t,0,0.9)"
        "+0.05*sin(2*PI*131.0*t)*(0.5+0.5*sin(2*PI*2.0*t))"
    )
    subprocess.check_call(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"aevalsrc='{bed_expr}':s=44100:d={TARGET_SEC}",
            "-af",
            "lowpass=f=1800,afade=t=in:st=0:d=0.6,afade=t=out:st=13.5:d=1.5,volume=0.35",
            str(bed_raw),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    # Crisp Spotify-host vocal polish + delayed narration over warm bed, normalized to 15.0s stereo MP3
    vocal_polish = (
        f"aresample=44100,{tempo_filter}"
        "highpass=f=85,"
        "equalizer=f=3000:width_type=q:width=1.2:g=3,"
        "acompressor=threshold=-18dB:ratio=3:attack=10:release=120,"
        "adelay=450|450,volume=1.35"
    )
    subprocess.check_call(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(bed_raw),
            "-i",
            str(voice_raw),
            "-filter_complex",
            f"[1:a]{vocal_polish}[vo];"
            "[0:a]aresample=44100[bg];"
            "[bg][vo]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,"
            "loudnorm=I=-16:TP=-1.5:LRA=9,apad=whole_dur=15,atrim=0:15[out]",
            "-map",
            "[out]",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "128k",
            str(out_mp3),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    final_dur = probe_duration(out_mp3)
    size_kb = out_mp3.stat().st_size / 1024
    voice_raw.unlink(missing_ok=True)
    bed_raw.unlink(missing_ok=True)
    print(f"Created {out_mp3.name}: {final_dur:.2f}s ({size_kb:.1f} KB)")


if __name__ == "__main__":
    main()
