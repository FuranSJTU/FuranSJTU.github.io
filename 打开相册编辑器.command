#!/bin/zsh
set -e
cd -- "$(dirname -- "$0")"
export ALBUM_EDITOR_OPEN=1
exec npm run editor
