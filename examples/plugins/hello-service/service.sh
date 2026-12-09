#!/bin/sh
# A service that answers each line X on its input with "echo:X". It exits when its input
# closes (Conduit closes it when the service is stopped, and if Conduit itself dies), and
# starts no other program, so nothing is left behind.
echo ready
while IFS= read -r line; do
  printf 'echo:%s\n' "$line"
done
