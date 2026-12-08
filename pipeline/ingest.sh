#!/bin/zsh
# Usage: ingest.sh <video> -> legt ~/Claude/video/projekte/<name>/ an (proxy.mp4, audio16k.wav, audio48k.wav, meta.json)
set -e
src="$1"; name="${${src:t}:r}"
dir="$HOME/Claude/video/projekte/$name"; mkdir -p "$dir"
ln -sf "${src:A}" "$dir/source.${src:e}"
ffprobe -v error -show_entries format=duration:stream=width,height,r_frame_rate:stream_side_data=rotation -of json "$src" > "$dir/meta.json"
[[ -f "$dir/audio16k.wav" ]] || ffmpeg -v error -y -i "$src" -vn -ac 1 -ar 16000 "$dir/audio16k.wav"
[[ -f "$dir/audio48k.wav" ]] || ffmpeg -v error -y -i "$src" -vn -ac 1 -ar 48000 "$dir/audio48k.wav"
# Proxy: 720x1280, dekodiert per Hardware (VideoToolbox, ca. 2,6× schneller bei 4K-HEVC), Rotation wird von ffmpeg automatisch angewendet; Keyframe jede Sekunde fürs schnelle Scrubben
[[ -f "$dir/proxy.mp4" ]] || ffmpeg -v error -y -hwaccel videotoolbox -i "$src" -vf "scale=720:1280:force_original_aspect_ratio=decrease" -r 30 \
  -c:v h264_videotoolbox -b:v 3M -g 30 -c:a aac -b:a 128k -movflags +faststart "$dir/proxy.mp4"
# Vorschaubild für die Projektliste
[[ -f "$dir/thumb.jpg" ]] || ffmpeg -v error -y -hwaccel videotoolbox -ss 2 -i "$dir/proxy.mp4" -frames:v 1 -vf scale=270:-1 -q:v 4 "$dir/thumb.jpg"
echo "ok $dir"
