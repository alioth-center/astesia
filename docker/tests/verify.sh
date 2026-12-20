#!/usr/bin/env bash
# Usage: docker/tests/verify.sh (no arguments, any working directory)
# Requires Bash 3.2+, POSIX tools and Docker with BuildKit and linux/amd64 support.
# The build needs network access. All checks run offline.
# Prints PASS/FAIL per check and a final RESULT. Exits 0 on success, 1 on failure,
# 130 on SIGINT or 143 on SIGTERM.
set -u

repo_root=$(CDPATH= cd "$(dirname "$0")/../.." && pwd) || exit 1
image=astesia-task-base:verify
run_id="$(date +%s)-$$"
label="astesia.verify.run=$run_id"
prefix="astesia-verify-$run_id"
probe='{"id":"probe-1","type":"get_state"}'
forbidden='EACCES|EPERM|EROFS|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|fetch failed'
failed=''

cleanup() {
    local containers volumes
    containers=$(docker ps -aq --filter "label=$label")
    [ -z "$containers" ] || docker rm -f $containers
    volumes=$(docker volume ls -q --filter "label=$label")
    [ -z "$volumes" ] || docker volume rm $volumes
} >/dev/null 2>&1
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

drun() {
    docker run --rm --network none --label "$label" "$@"
}

# Records failures in $failed; never call on the right side of a pipe.
check() {
    local ac=$1 description=$2 out
    shift 2
    if out=$("$@" 2>&1); then
        echo "PASS $ac $description"
        return
    fi
    echo "FAIL $ac $description"
    printf '%s\n' "$out" | sed 's/^/    /'
    case " $failed " in
        *" $ac "*) ;;
        *) failed="$failed $ac" ;;
    esac
}

if ! docker build --platform linux/amd64 -t "$image" "$repo_root"; then
    echo 'FAIL AC-8 build image'
    echo 'RESULT: FAIL AC-8'
    exit 1
fi
echo 'PASS AC-8 build image'

task_vol=$(docker volume create --label "$label" "$prefix-task")
workspace_vol=$(docker volume create --label "$label" "$prefix-workspace")
out_vol=$(docker volume create --label "$label" "$prefix-out")
seed=$(docker create --network none --label "$label" -v "$task_vol:/opt/task" "$image") &&
    docker cp "$repo_root/docker/tests/fixtures/." "$seed:/opt/task/"

check AC-1 'node version >= 22.19' drun "$image" sh -c '
    v=$(node --version) || exit 1
    printf "%s\n" "$v"
    case $v in *[!0-9.v]*) exit 1 ;; esac
    printf "%s\n" "$v" | grep -Eq "^v[0-9]+\.[0-9]+\.[0-9]+$" || exit 1
    major=${v#v}; minor=${major#*.}; major=${major%%.*}; minor=${minor%%.*}
    [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 19 ]; }
' sh "$probe" "$forbidden"
check AC-1 'erasable TypeScript runs natively' drun -v "$task_vol:/opt/task:ro" "$image" sh -c '
    out=$(node /opt/task/typed.ts); rc=$?
    [ -z "$out" ] || printf "%s\n" "$out"
    [ "$rc" -eq 0 ] && [ "$out" = typed-ok ]
' sh "$probe" "$forbidden"
check AC-1 'enum TypeScript fails as unsupported syntax' drun -v "$task_vol:/opt/task:ro" "$image" sh -c '
    out=$(node /opt/task/enum.ts 2>&1); rc=$?
    [ -z "$out" ] || printf "%s\n" "$out"
    [ "$rc" -ne 0 ] && printf "%s\n" "$out" | grep -qF ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX
' sh "$probe" "$forbidden"
check AC-2 'rg, fd and pi 1.10.0 run offline' drun "$image" sh -c '
    rg --version && fd --version || exit 1
    out=$(pi --version); rc=$?
    [ -z "$out" ] || printf "%s\n" "$out"
    [ "$rc" -eq 0 ] || exit "$rc"
    trimmed=$(printf "%s" "$out" | node -e "process.stdout.write(require(\"node:fs\").readFileSync(0,\"utf8\").trim())") || exit 1
    [ "$trimmed" = 1.10.0 ]
' sh "$probe" "$forbidden"
check AC-2 'pi resolves to official package path' drun "$image" sh -c '
    bin=$(command -v pi) || exit 1
    printf "%s\n" "$bin"
    [ "$bin" = /usr/local/bin/pi ] || exit 1
    target=$(readlink -f /usr/local/bin/pi) || exit 1
    printf "%s\n" "$target"
    case $target in
        /usr/local/lib/node_modules/@earendil-works/pi-coding-agent/*) ;;
        *) exit 1 ;;
    esac
' sh "$probe" "$forbidden"
check AC-2 'no legacy @mariozechner/pi-coding-agent installed' drun "$image" sh -c '
    hits=$(find /usr/local/lib/node_modules -path "*/@mariozechner/pi-coding-agent" -print) || exit 1
    [ -z "$hits" ] || { printf "%s\n" "$hits"; exit 1; }
' sh "$probe" "$forbidden"
check AC-2 'PID 1 is tini' drun "$image" sh -c '
    pid1=$(cat /proc/1/comm) || exit 1
    printf "%s\n" "$pid1"
    [ "$pid1" = tini ]
' sh "$probe" "$forbidden"
check AC-3 'default env vars enforce offline and isolated dirs' drun "$image" sh -c '
    printf "%s\n" "${PI_OFFLINE-}" "${PI_SKIP_VERSION_CHECK-}" "${PI_CODING_AGENT_DIR-}" "${TMPDIR-}"
    [ "${PI_OFFLINE-}" = 1 ] && [ "${PI_SKIP_VERSION_CHECK-}" = 1 ] &&
        [ "${PI_CODING_AGENT_DIR-}" = /var/lib/pi-agent ] && [ "${TMPDIR-}" = /var/tmp/pi ]
' sh "$probe" "$forbidden"
check AC-3 'state and temp dirs are 1777 and writable' drun "$image" sh -c '
    for d in /var/lib/pi-agent /var/tmp/pi; do
        [ -d "$d" ] || { printf "not a dir: %s\n" "$d"; exit 1; }
        mode=$(stat -c %a "$d") || exit 1
        printf "%s %s\n" "$d" "$mode"
        [ "$mode" = 1777 ] || exit 1
        touch "$d/.verify-write" && rm "$d/.verify-write" || exit 1
    done
' sh "$probe" "$forbidden"
check AC-3 'node tmpdir and compile cache use /var/tmp/pi' drun "$image" sh -c '
    tmp=$(node -p "require(\"node:os\").tmpdir()") || exit 1
    cache=$(node -p "require(\"node:module\").enableCompileCache().directory") || exit 1
    printf "%s\n%s\n" "$tmp" "$cache"
    [ "$tmp" = /var/tmp/pi ] && [ "$cache" = /var/tmp/pi/node-compile-cache ]
' sh "$probe" "$forbidden"
check AC-3 'pi writes state to /var/lib/pi-agent instead of HOME' drun "$image" sh -c '
    before=$(ls -A /var/lib/pi-agent) || exit 1
    [ -z "$before" ] || { printf "not empty before probe:\n%s\n" "$before"; exit 1; }
    printf "%s\n" "$1" | pi --mode rpc --no-approve --no-extensions --no-session
    rc=$?
    [ "$rc" -eq 0 ] || { printf "rpc-exit=%s\n" "$rc"; exit "$rc"; }
    after=$(ls -A /var/lib/pi-agent) || exit 1
    [ -n "$after" ] || { printf "still empty after probe\n"; exit 1; }
    [ ! -e "$HOME/.pi/agent" ] || { printf "unexpected %s/.pi/agent\n" "$HOME"; exit 1; }
' sh "$probe" "$forbidden"
check AC-4 'default user is node (1000:1000)' drun "$image" sh -c '
    u=$(id -u) && g=$(id -g) && n=$(id -un) || exit 1
    printf "%s\n%s\n%s\n" "$u" "$g" "$n"
    [ "$u" = 1000 ] && [ "$g" = 1000 ] && [ "$n" = node ]
' sh "$probe" "$forbidden"
check AC-4 'uid 1001 writes state/tmp and runs pi without EACCES' drun --user 1001:1001 "$image" sh -c '
    out=$(touch /var/lib/pi-agent/.verify-1001 /var/tmp/pi/.verify-1001 2>&1); rc=$?
    [ "$rc" -eq 0 ] || { printf "touch-exit=%s\n%s\n" "$rc" "$out"; exit "$rc"; }
    help_out=$(pi --help 2>&1); rc=$?
    [ "$rc" -eq 0 ] || { printf "help-exit=%s\n%s\n%s\n" "$rc" "$out" "$help_out"; exit "$rc"; }
    rpc_out=$(printf "%s\n" "$1" | pi --mode rpc --no-approve --no-extensions --no-session 2>&1); rc=$?
    all=$(printf "%s\n" "$out" "$help_out" "$rpc_out")
    printf "%s\n" "$all"
    [ "$rc" -eq 0 ] || { printf "rpc-exit=%s\n" "$rc"; exit "$rc"; }
    printf "%s\n" "$rpc_out" | grep -qF "\"success\":true" || { printf "missing \"success\":true\n"; exit 1; }
    ! printf "%s\n" "$all" | grep -qF EACCES || { printf "unexpected EACCES\n"; exit 1; }
' sh "$probe" "$forbidden"
check AC-5 'tini reaps orphan processes' drun "$image" sh -c '
    (sleep 1 &)
    sleep 2
    z=0
    for f in /proc/[0-9]*/stat; do
        s=$(sed -e "s/.*) //" -e "s/ .*//" "$f" 2>/dev/null) || continue
        [ "$s" = Z ] && z=$((z + 1))
    done
    printf "zombies=%s\n" "$z"
    [ "$z" -eq 0 ]
' sh "$probe" "$forbidden"
ready=0; stop_rc=1; stop_out=''; inspect_rc=1; exit_code=''; logs_rc=1; logs=''
cid=$(docker run -d --network none --label "$label" "$image" node -e '
    process.on("SIGTERM", () => process.stdout.write("got SIGTERM\n", () => process.exit(0)));
    console.log("ready");
    setInterval(() => {}, 1000);
' 2>&1); run_rc=$?
if [ "$run_rc" -eq 0 ] && [ -n "$cid" ]; then
    i=0
    while [ "$i" -lt 15 ]; do
        logs=$(docker logs "$cid" 2>&1); logs_rc=$?
        if [ "$logs_rc" -eq 0 ] && printf '%s\n' "$logs" | grep -qF ready; then
            ready=1; break
        fi
        sleep 1; i=$((i + 1))
    done
    stop_out=$(docker stop --time 10 "$cid" 2>&1); stop_rc=$?
    exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$cid" 2>&1); inspect_rc=$?
    logs=$(docker logs "$cid" 2>&1); logs_rc=$?
fi
sigterm_ok=0
if [ "$run_rc" -eq 0 ] && [ -n "$cid" ] && [ "$ready" -eq 1 ] && [ "$stop_rc" -eq 0 ] &&
    [ "$inspect_rc" -eq 0 ] && [ "$exit_code" = 0 ] && [ "$logs_rc" -eq 0 ] &&
    printf '%s\n' "$logs" | grep -qF 'got SIGTERM'; then
    sigterm_ok=1
fi
sigterm_diag=$(
    printf 'run_rc=%s ready=%s stop_rc=%s inspect_rc=%s exit_code=%s logs_rc=%s\n' \
        "$run_rc" "$ready" "$stop_rc" "$inspect_rc" "$exit_code" "$logs_rc"
    [ -z "$cid" ] || printf 'cid/run=%s\n' "$cid"
    [ -z "$stop_out" ] || printf 'stop=%s\n' "$stop_out"
    [ -z "$logs" ] || printf 'logs:\n%s\n' "$logs"
)
check AC-5 'tini forwards SIGTERM to direct child' sh -c 'printf "%s\n" "$1"; [ "$2" -eq 1 ]' sh "$sigterm_diag" "$sigterm_ok"
out=$(drun "$image"); rc=$?
check AC-6 'default command prints node version' sh -c '
    printf "rc=%s\n%s\n" "$2" "$1"
    [ "$2" -eq 0 ] || exit 1
    case $1 in *[!0-9.v]*) exit 1 ;; esac
    printf "%s\n" "$1" | grep -Eq "^v[0-9]+\.[0-9]+\.[0-9]+$"
' sh "$out" "$rc"
out=$(drun "$image" sh -c 'exit 3' sh "$probe" "$forbidden" 2>&1); rc=$?
check AC-6 'command exit code 3 passes through' sh -c 'printf "rc=%s\n" "$1"; [ -z "$2" ] || printf "%s\n" "$2"; [ "$1" -eq 3 ]' sh "$rc" "$out"
check AC-6 'workdir and prebuilt dirs match contract' drun "$image" sh -c '
    wd=$(pwd) && [ -d /opt/task ] && [ -d /out ] && mode=$(stat -c %a /out) || exit 1
    printf "%s %s\n" "$wd" "$mode"
    [ "$wd" = /workspace ] && [ "$mode" = 1777 ]
' sh "$probe" "$forbidden"
check AC-6 'mounted stub CLI runs offline' drun \
    -v "$task_vol:/opt/task:ro" -v "$workspace_vol:/workspace:ro" -v "$out_vol:/out" "$image" \
    node /opt/task/stub-cli.ts --workspace /workspace --prompt /opt/task/prompt.txt \
    --trace /out/trace.jsonl --model-config /opt/task/model-config.json --pi /usr/local/bin/pi
check AC-6 'stub CLI trace matches and workspace stays empty' drun \
    -v "$out_vol:/out:ro" -v "$workspace_vol:/workspace:ro" "$image" sh -c '
    trace=$(cat /out/trace.jsonl) || exit 1
    printf "%s\n" "$trace"
    for tok in "\"pid1\":\"tini\"" "\"pi\":\"/usr/local/bin/pi\"" "\"command\":\"get_state\"" "\"success\":true"; do
        printf "%s\n" "$trace" | grep -qF "$tok" || { printf "missing %s\n" "$tok"; exit 1; }
    done
    ws=$(ls -A /workspace) || exit 1
    [ -z "$ws" ] || { printf "workspace not empty:\n%s\n" "$ws"; exit 1; }
' sh "$probe" "$forbidden"
check AC-7 'pi --help exits 0 offline' drun "$image" pi --help
check AC-7 'pi rpc get_state succeeds without forbidden errors' drun "$image" sh -c '
    out="${TMPDIR:?}/rpc.out"; err="${TMPDIR:?}/rpc.err"
    printf "%s\n" "$1" | pi --mode rpc --no-approve --no-extensions --no-session >"$out" 2>"$err"; rc=$?
    printf "rpc-exit=%s\n" "$rc"
    cat "$out" "$err" || exit 1
    [ "$rc" -eq 0 ] || exit "$rc"
    node -e "
        const lines = require(\"node:fs\").readFileSync(process.argv[1], \"utf8\").split(/\\r?\\n/);
        const ok = lines.some((l) => {
            try { const o = JSON.parse(l); return o && o.command === \"get_state\" && o.success === true; }
            catch { return false; }
        });
        if (!ok) { console.error(\"missing valid get_state success line\"); process.exit(1); }
    " "$out" || exit 1
    grep -E "$2" "$out" "$err"; grc=$?
    [ "$grc" -eq 1 ] || { printf "grep-exit=%s\n" "$grc"; exit 1; }
' sh "$probe" "$forbidden"

if [ -n "$failed" ]; then
    echo "RESULT: FAIL$failed"
    exit 1
fi
echo 'RESULT: PASS'
exit 0
