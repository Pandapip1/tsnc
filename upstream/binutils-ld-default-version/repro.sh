#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out=$(mktemp -d)
as a.s -o "$out/a.o"; as b.s -o "$out/b.o"; as m.s -o "$out/m.o"
ld -shared --version-script=a.map "$out/a.o" -o "$out/liba.so"
ld -shared --version-script=b.map "$out/b.o" -o "$out/libb.so"
ld -pie "$out/m.o" "$out/libb.so" "$out/liba.so" -o "$out/m_pie"
readelf -rV "$out/m_pie"
objdump -d "$out/m_pie" | grep -A1 'call'
