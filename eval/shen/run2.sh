#!/bin/sh
# 用法：eval/shen/run2.sh <书的文件夹>  按 directions.txt 一行一场写下去，过程写进 <书>/write.log
# 开头导入了 3 场；已经写过的方向跳过，中断后用同样的命令接着写
B="$1"
DIR="$(cd "$(dirname "$0")" && pwd)"
done_n=$(( $(ls "$B/scenes" | wc -l) - 3 ))
n=0
while IFS= read -r d; do
  [ -z "$d" ] && continue
  n=$((n + 1))
  [ "$n" -le "$done_n" ] && continue
  echo "=== $(date +%H:%M:%S) 方向：$d" >> "$B/write.log"
  "$DIR/../../bin/nh" next "$B" -d "$d" >> "$B/write.log" 2>&1 || { echo "失败：$d" >> "$B/write.log"; exit 1; }
done < "$DIR/directions.txt"
echo "=== $(date +%H:%M:%S) 完成" >> "$B/write.log"
