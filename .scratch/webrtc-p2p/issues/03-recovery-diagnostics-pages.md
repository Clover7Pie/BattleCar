# Recovery diagnostics and static pages

Status: done

## Scope

Add reconnect/resume and authoritative state recovery, connection diagnostics, TURN configuration support, and a static GitHub Pages build/deployment workflow.

## Acceptance

- Reconnecting guests recover their existing player state from the active host.
- UI shows ping, FPS, tick rate, estimated packet loss, and approximate network transfer.
- Static build supports the GitHub Pages repository path and room invite URLs preserve it.
- Documentation explains PeerJS signaling, STUN/TURN configuration, host availability, and static deployment.
