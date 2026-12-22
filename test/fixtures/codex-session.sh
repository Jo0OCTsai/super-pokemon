#!/bin/sh
# Fixed JSONL fixture in a private Alpine tmpfs. No eval or model calls.
set -eu
if [ "$1" = --version ]; then echo 'codex-cli 0.179.0'; exit; fi
if [ "$2" = --help ]; then echo 'app-server --listen'; exit; fi
[ "$*" = 'app-server --listen stdio://' ] || exit 1
work=$PWD
case "$work" in
  /spm/repo) ;;
  /workspace) [ "$HOME" = /home/agent ] && [ -z "${OPENAI_API_KEY-}" ] || exit 1
    cd "$HOME" ;;
  *) exit 1 ;;
esac
thread='{"id":"box-session","cwd":"'"$work"'","ephemeral":false,"status":{"type":"idle"}}'
opened="{\"thread\":$thread,\"cwd\":\"$work\",\"approvalPolicy\":\"on-request\",\"approvalsReviewer\":\"user\",\"sandbox\":{\"type\":\"workspaceWrite\",\"networkAccess\":false,\"writableRoots\":[]}}"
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
      if [ "$work" = /workspace ]; then
        echo '{"method":"item/started","params":{"threadId":"box-session","turnId":"turn","item":{"type":"fileChange","id":"change","changes":[{"path":"note.txt","kind":{"type":"update"}}]}}}'
        echo '{"method":"item/fileChange/requestApproval","id":5,"params":{"threadId":"box-session","turnId":"turn","itemId":"change"}}'
      elif [ -e resumed ] && [ ! -e ask_again ]; then complete '收到 第二轮'; else
        echo '{"method":"item/commandExecution/requestApproval","id":5,"params":{"threadId":"box-session","turnId":"turn","itemId":"pwd","cwd":"/spm/repo","command":"pwd"}}'
      fi ;;
    *'"id":5,"result":{"decision":"decline"}'*)
      [ "$work" = /workspace ] || exit 8
      echo '{"method":"serverRequest/resolved","params":{"threadId":"box-session","turnId":"turn","requestId":5}}'
      echo '{"method":"item/commandExecution/requestApproval","id":6,"params":{"threadId":"box-session","turnId":"turn","itemId":"pwd","cwd":"/workspace","command":"pwd"}}' ;;
    *'"id":5,"result":{"decision":"accept"}'*|*'"id":6,"result":{"decision":"accept"}'*)
      # The file escalation is denied. Only pwd may be approved. The second
      # action exercises the already-writable work mount, outside escalation.
      if [ "$work" = /workspace ]; then
        if [ -e resumed ]; then
          [ -e allowed ] && [ "$(cat /workspace/result.txt)" = first ] || exit 7
          echo second >/workspace/result.txt
        else
          [ ! -e allowed ] && [ "$(cat /workspace/note.txt)" = original ] || exit 6
          echo first >/workspace/result.txt
        fi
        echo '2 passed' >/workspace/tests.txt
      elif [ -e allowed ]; then touch /spm/duplicate; exit 4; fi
      touch allowed; complete accept ;;
    *) exit 2 ;;
  esac
done
