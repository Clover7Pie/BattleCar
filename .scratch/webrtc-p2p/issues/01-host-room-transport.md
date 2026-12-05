# Host room transport

Status: done

## Scope

Create browser-hosted rooms using PeerJS signaling and WebRTC DataChannels. Move authoritative room/game state into a browser-compatible runtime, preserve invite codes and game modes, and separate reliable control messages from unreliable input/snapshot traffic.

## Acceptance

- Host creates a six-character room code and retains authority over room state.
- Guests join by code/link and are capped at four players.
- Host-authoritative actions and room transitions work for versus and co-op; solo remains local.
- Reliable and unreliable channels are opened and validated separately.
- Disconnecting guests can resume from host-held state while the room remains alive.

## Comments

- Use PeerJS Cloud signaling and default Google STUN.
- Allow externally supplied TURN/ICE settings; never commit long-lived TURN credentials.
