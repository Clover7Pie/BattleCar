# Simulation and presentation

Status: done

## Scope

Add a fixed 60 Hz authoritative simulation loop, configurable network send rates, client movement prediction with input acknowledgement and reconciliation, and buffered interpolation for remote entities.

## Acceptance

- Simulation tick rate is independent of render and network rates.
- Prediction applies local movement immediately and replays unacknowledged inputs after host snapshots.
- Remote players and enemies interpolate between timestamped snapshots.
- High-frequency snapshots carry monotonically increasing sequence/tick values.

## Comments

- Keep simulation reusable in Node tests and browser builds.
