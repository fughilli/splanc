# Proposing a registry entry

The agent (or anyone) adds a module that the registry doesn't know yet. An entry is only
useful if its driver has run against the real part, so every proposal carries evidence.

1. **Check first.** `find_peripheral` with the address from `scan_i2c` (or the USB VID:PID).
   If an entry matches, use it; improve it instead of adding a second one.
2. **Write and run the driver** on a lamp with the module attached: `deploy_driver`, then
   `driver_state` until the exports move the way the datasheet says they should. Keep every
   setting in a `cfg_*` function (README.md) so the agent can re-target it.
3. **Make the entry** in `peripherals/<vendor>.<name>/`: `peripheral.json`, `driver.fx`, and a
   short `REGISTERS.md` or a datasheet link for what the driver reads. Fill `i2c.identify`
   whenever the part has an ID register: an address alone is ambiguous on a shared bus.
   Set `status` to `bench-tested`.
4. **Regenerate and test:** `bazel run //peripherals:gen_registry` and
   `bazel test //peripherals:registry_test` (the driver must compile, the manifest must
   validate, the generated module must be fresh).
5. **Open a pull request** titled `peripherals: <id>` with the evidence in the description:
   the lamp's firmware version, the `driver_state` output with the module idle and in use,
   and a photo of the module. The agent can draft the files and the description; a person
   opens the PR (the agent never pushes on its own).

A maintainer who reproduces the result on their own lamp sets `status` to `verified`.

**Never in an entry:** credentials, a user's network or location details, or firmware a
module's vendor doesn't allow redistributing (link to it instead).
