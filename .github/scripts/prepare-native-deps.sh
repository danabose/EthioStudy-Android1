#!/usr/bin/env bash
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
native="$root/app/src/main/cpp"
ct2="$native/ctranslate2"
sentencepiece="$native/sentencepiece"

if [ ! -d "$ct2/.git" ]; then
  git clone --quiet --depth 1 --branch v4.8.4 --recurse-submodules --shallow-submodules \
    https://github.com/OpenNMT/CTranslate2 "$ct2"
fi
expected_ct2=5de572ef60b67a0276c5989ee73d0072808ff4c3
actual_ct2="$(git -C "$ct2" rev-parse HEAD)"
if [ "$actual_ct2" != "$expected_ct2" ]; then
  echo "CTranslate2 checkout is $actual_ct2, expected $expected_ct2." >&2
  exit 1
fi

if [ ! -d "$sentencepiece/.git" ]; then
  git clone --quiet --depth 1 --branch v0.2.0 https://github.com/google/sentencepiece "$sentencepiece"
fi

pool="$ct2/src/thread_pool.cc"
unpatched='#if !defined(__linux__) || defined(_OPENMP)'
patched='#if !defined(__linux__) || defined(_OPENMP) || defined(__ANDROID__)'
if grep -Fqx "$unpatched" "$pool"; then
  sed -i 's/#if !defined(__linux__) || defined(_OPENMP)$/#if !defined(__linux__) || defined(_OPENMP) || defined(__ANDROID__)/' "$pool"
elif ! grep -Fqx "$patched" "$pool"; then
  echo "CTranslate2 thread affinity source no longer matches the Android patch." >&2
  exit 1
fi
