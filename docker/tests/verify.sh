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

# TODO(skeleton): AC-1 Node version and native TypeScript support
# TODO(skeleton): AC-2 Installed tools, Pi package and PID 1
# TODO(skeleton): AC-3 Offline defaults and isolated state and temporary files
# TODO(skeleton): AC-4 Default and alternate user permissions
# TODO(skeleton): AC-5 Orphan reaping and SIGTERM forwarding
# TODO(skeleton): AC-6 Default command, exit codes and mounted CLI
# TODO(skeleton): AC-7 Offline Pi help and RPC response

if [ -n "$failed" ]; then
    echo "RESULT: FAIL$failed"
    exit 1
fi
echo 'RESULT: PASS'
exit 0
