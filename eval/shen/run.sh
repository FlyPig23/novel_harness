#!/bin/sh
# 用法：eval/shen/run.sh <书的文件夹>  按 directions.txt 一行一场写下去，过程写进 <书>/write.log
B="$1"
DIR="$(cd "$(dirname "$0")" && pwd)"
while IFS= read -r d; do
  [ -z "$d" ] && continue
  echo "=== $(date +%H:%M:%S) 方向：$d" >> "$B/write.log"
  "$DIR/../../bin/nh" next "$B" -d "$d" >> "$B/write.log" 2>&1 || { echo "失败：$d" >> "$B/write.log"; exit 1; }
done < "$DIR/directions.txt"
echo "=== $(date +%H:%M:%S) 完成" >> "$B/write.log"
