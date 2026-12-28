# pi deploy secrets (never committed)

Everything in this directory is gitignored except this README and `.gitignore`.
It holds the per-operator, locally-generated/provisioned secrets for the `pi/*`
rigs. None of it is baked into the nix store or git.

| file                    | what it is                                                      | how to (re)create                                         |
| ----------------------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| `deploy_key[.pub]`      | SSH key for `deploy_live` / `hitl.ssh` (root@rig)               | `bazel run //pi/hitl:hitl.keys -- init`                   |
| `deploy_key.HOST[.pub]` | that one rig host's own key; replaces `deploy_key` host by host | `pi/hitl/scripts/rig-keys.sh` (order of steps at its top) |
| `tailscale-authkey`     | Tailscale auth key, pre-seeded to the rig                       | mint at <https://login.tailscale.com/admin/settings/keys> |
| `wifi-seed.yaml`        | extra WiFi networks seeded onto the rig at runtime              | hand-written (schema below)                               |

## Runtime WiFi (`wifi-seed.yaml`)

The rig's _baked_ WiFi (BigVibes/FugLink) is in `pi/hitl/wifi.yaml`, compiled into
the image. To add networks to a running rig **without a rebuild** — and have them
survive redeploys — seed them as a persistent layer. Put extra networks here
(same schema as `wifi.yaml`):

```yaml
- ssid: CoffeeShop
  psk: latte12345
  priority: 25
- ssid: OpenGuest # open network — omit psk
  priority: 15
```

Then apply them (composes with the baked set by priority):

```sh
bazel run //pi/hitl:seed_wifi                        # seed all of wifi-seed.yaml
bazel run //pi/hitl:seed_wifi -- --ssid X --psk Y    # one-off, no file
bazel run //pi/hitl:seed_wifi -- --list              # show seeded networks
bazel run //pi/hitl:seed_wifi -- --remove CoffeeShop
```

Seeded networks live in `/etc/NetworkManager/system-connections` on the rig;
`switch-to-configuration` never touches that dir, so a redeploy won't clobber them.

## Tailscale auth key

The rig reads its auth key from `/var/lib/tailscale/authkey` (see
`services.tailscale.authKeyFile` in `pi/hitl/nix/hitl-app.nix`). A **reflash wipes
`/var/lib`**, so after reflashing, re-seed it:

```sh
bazel run //pi/hitl:seed_tailscale_authkey
```

Keep the key here so it isn't lost. It's a reusable, standing secret — rotate it in
the Tailscale console if it's ever exposed, then overwrite `tailscale-authkey` with
the new value and re-seed.
