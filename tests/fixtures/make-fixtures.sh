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
# Legendas que atravessam as emendas, anexos e timecode (casos que quebravam o "concat")
cat > subs.srt <<'SRT'
1
00:00:08,000 --> 00:00:30,000
Legenda longa que atravessa várias emendas

2
00:00:40,000 --> 00:00:55,000
Outra legenda
SRT
mk h_subs.mp4   -i a.mp4 -i subs.srt -map 0 -map 1 -c copy -c:s mov_text
mk i_attach.mkv -i b.mkv -i subs.srt -map 0 -map 1 -c copy -attach ../make-fixtures.sh -metadata:s:t mimetype=application/x-truetype-font
mk j_tc.mov     -i c.mov -map 0 -c copy -timecode 01:00:00:00
# 5 minutos, quadro-chave a cada 1 s, baixa resolução: muitas partes com limite pequeno
mk k_long.mp4   -f lavfi -i testsrc2=size=320x180:rate=15:duration=300 -f lavfi -i sine=frequency=440:duration=300 -c:v libx264 -preset ultrafast -b:v 100k -maxrate 100k -bufsize 200k -g 15 -keyint_min 15 -sc_threshold 0 -pix_fmt yuv420p -c:a aac -b:a 32k -ac 1
ls -l
