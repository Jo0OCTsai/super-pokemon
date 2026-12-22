#!/bin/sh
# Fixed JSONL fixture in a private Alpine tmpfs. No eval or model calls.
set -eu
if [ "$1" = --version ]; then echo 'codex-cli 0.179.0'; exit; fi
if [ "$2" = --help ]; then echo 'app-server --listen'; exit; fi
[ "$*" = 'app-server --listen stdio://' ] && [ "$PWD" = /spm/repo ] || exit 1
thread='{"id":"box-session","cwd":"/spm/repo","ephemeral":false,"status":{"type":"idle"}}'
opened="{\"thread\":$thread,\"cwd\":\"/spm/repo\",\"approvalPolicy\":\"on-request\",\"approvalsReviewer\":\"user\",\"sandbox\":{\"type\":\"workspaceWrite\",\"networkAccess\":false,\"writableRoots\":[]}}"
result() { printf '{"id":"%s","result":%s}\n' "$id" "$1"; }
complete() {
  printf '{"method":"item/completed","params":{"threadId":"box-session","turnId":"turn","item":{"id":"answer","type":"agentMessage","phase":"final_answer","text":"%s"}}}\n' "$1"
  echo '{"method":"turn/completed","params":{"threadId":"box-session","turn":{"id":"turn","status":"completed"}}}'
}
while IFS= read -r frame; do
  id=$(printf %s "$frame" | sed -n 's/^{"id":"\(spm-[0-9]*\)".*/\1/p')
  case "$frame" in
    *'"method":"initialize"'*) result '{"userAgent":"codex_cli_rs/0.179.0 (Alpine fixture)"}' ;;
    *'"method":"initialized"'*) ;;
    *'"method":"thread/start"'*) [ ! -e started ]; touch started; result "$opened" ;;
    *'"method":"thread/read"'*'"threadId":"box-session"'*) [ -e allowed ]; result "{\"thread\":$thread}" ;;
    *'"method":"thread/resume"'*'"threadId":"box-session"'*) [ -e allowed ]; touch resumed; result "$opened" ;;
    *'"method":"turn/start"'*)
      result '{"turn":{"id":"turn","status":"inProgress"}}'
      if [ -e resumed ] && [ ! -e ask_again ]; then complete '收到 第二轮'; else
        echo '{"method":"item/commandExecution/requestApproval","id":5,"params":{"threadId":"box-session","turnId":"turn","itemId":"pwd","cwd":"/spm/repo","command":"pwd"}}'
      fi ;;
    *'"id":5,"result":{"decision":"accept"}'*)
      if [ -e allowed ]; then touch /spm/duplicate; exit 4; fi
      touch allowed; complete accept ;;
    *) exit 2 ;;
  esac
done
