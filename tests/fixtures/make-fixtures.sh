#!/usr/bin/env bash
# Gera vídeos de teste (60 s, 1280x720, 30 fps, quadro-chave a cada 2 s) em tests/fixtures/out/.
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p out; cd out
V="-f lavfi -i testsrc2=size=1280x720:rate=30:duration=60"
A="-f lavfi -i sine=frequency=440:duration=60"
H264="-c:v libx264 -preset ultrafast -b:v 2M -maxrate 2M -bufsize 4M -g 60 -keyint_min 60 -sc_threshold 0 -pix_fmt yuv420p"
mk() { [ -s "$1" ] || ffmpeg -v error -y "${@:2}" "$1"; }
mk a.mp4        $V $A $H264 -c:a aac
mk b.mkv        $V $A $H264 -c:a aac
mk c.mov        $V $A $H264 -c:a aac
mk d.webm       $V $A -c:v libvpx -b:v 1M -g 60 -deadline realtime -cpu-used 8 -c:a libvorbis
mk e.ts         $V $A $H264 -c:a aac -f mpegts
mk f_noaudio.mp4 $V $H264
# TS de bitrate baixo: a sobrecarga do container passa de 35% do arquivo
mk g_lowbr.ts   -f lavfi -i testsrc2=size=320x180:rate=15:duration=60 -f lavfi -i sine=frequency=440:duration=60 -c:v libx264 -preset ultrafast -b:v 40k -maxrate 40k -bufsize 80k -g 30 -keyint_min 30 -sc_threshold 0 -pix_fmt yuv420p -c:a aac -b:a 24k -ac 1 -f mpegts
ls -l
