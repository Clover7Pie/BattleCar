# Host-authoritative WebRTC multiplayer

Status: completed

## Goal

Move multiplayer gameplay from the Node process to a browser-hosted authoritative simulation that communicates over WebRTC DataChannels. The game must work from static hosting such as GitHub Pages; no dedicated game simulation server or cloud database is required.

## Requirements

- The room host runs enemy AI, collision and damage checks, physics, random events, and authoritative state.
- Players create a room and share a six-character code; guests join by entering the code or opening an invite URL.
- Use WebRTC DataChannels with reliable control/important-event delivery and unreliable, sequenced input/snapshot delivery.
- Run authoritative simulation on a 60 Hz fixed timestep. Configure input and snapshot rates independently, defaulting to 30 Hz and 25 Hz.
- Provide client-side movement prediction, input acknowledgement/reconciliation, and buffered interpolation for remote entities.
- Support disconnect/reconnect, resume within the current host session, and full-state recovery.
- Separate game simulation, rendering, and networking.
- Show ping, FPS, tick rate, estimated packet loss, and approximate network throughput.
- Use PeerJS Cloud for signaling and Google STUN by default; allow an external TURN credential endpoint or ICE server configuration without committing long-lived secrets.
- Publish as static assets, including a GitHub Pages workflow that supports a repository subpath.
- Do not use a cloud database as the primary source of live battle state.

## Constraints

- The host browser must remain open and connected for the room to run. Host migration is not part of this change.
- TURN service credentials must be short-lived or provided by a separately configured credential endpoint; static-site secrets cannot be private.
- Existing solo and cooperative/versus game rules should remain intact.

## Acceptance

- Two browser contexts can create/join a room and receive consistent host-authoritative results through a fake, deterministic PeerJS transport in tests.
- Simulation advances at 60 Hz while state snapshots and input sends use independently configurable rates.
- Prediction replays unacknowledged input after authoritative correction; remote entities render from buffered snapshots.
- Critical state changes are sent over reliable DataChannels; high-frequency inputs and snapshots use unreliable DataChannels.
- Reconnect restores the same player's host-held state while the host session is alive.
- Diagnostics expose ping, FPS, tick rate, estimated packet loss, and approximate transferred bytes.
- A production build is static and can be deployed under `/BattleCar/` on GitHub Pages.
- Existing game behavior checks and type/build checks pass.
