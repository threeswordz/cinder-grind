#!/usr/bin/env bash
# The canonical recovery root must already be private and controlled by the operator.
# One capture per root; a crash leaves a lock for explicit operator inspection.
recovery_capture_lock=''

acquire_recovery_capture_lock() {
  local root="$1"
  [[ -z "$recovery_capture_lock" && "$root" = /* && "$root" != / && -d "$root" && ! -L "$root" ]] || return 1
  local candidate="$root/.capture-in-progress"
  if ! mkdir -m 700 -- "$candidate" 2>/dev/null; then
    return 1
  fi
  recovery_capture_lock="$candidate"
}

release_recovery_capture_lock() {
  [[ -n "$recovery_capture_lock" ]] || return 0
  # Never recursively remove a lock or remove a lock this process did not acquire.
  if ! rmdir -- "$recovery_capture_lock"; then
    return 1
  fi
  recovery_capture_lock=''
}
