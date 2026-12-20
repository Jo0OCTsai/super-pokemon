#!/bin/zsh -f
# This script runs only when the user chooses to install this exact local package.
set -eu
cd -- "$(dirname -- "$0")"
harness='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
package="$PWD/__SPROUT_ARCHIVE__"
if [[ ! -x "$harness" || ! -f "$package" ]]; then
  print -u2 "需要 /Applications 中的 DeepSeek Harness，以及与安装脚本同目录的插件压缩包。"
  exit 1
fi
if /usr/bin/pgrep -f '^/Applications/DeepSeek Harness\.app/Contents/MacOS/DeepSeek Harness( |$)' >/dev/null; then
  print -u2 "请先在 DeepSeek Harness 中按 ⌘Q 完全退出，再打开此安装脚本。"
  exit 1
fi
print '正在将super-pokemon加入 dsh Desktop。已有会话和其他插件会保留。'
"$harness" plugin --profile desktop add --offline --ignore-scripts "file:$package"
print '已安装。重新启动 DeepSeek Harness 后，在会话中输入 /spm open 打开工作台。'
print '请保留插件压缩包的位置，以便 dsh 以后重新解析本地依赖。'
