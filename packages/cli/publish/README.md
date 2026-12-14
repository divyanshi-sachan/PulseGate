# pulsegate

Command line for [PulseGate](https://github.com/divyanshi-sachan/PulseGate), a self-hostable API gateway.
It runs offline against configuration files and, for `status` and `routes`, against a gateway's admin port.

```bash
npx pulsegate init              # writes routes.yaml and clients.yaml (never overwrites)
npx pulsegate validate routes.yaml --clients clients.yaml
npx pulsegate keygen --client my-app
npx pulsegate explain RATE_LIMITED
```

`status` and `routes` read the admin token from `PULSEGATE_ADMIN_TOKEN` only. Requires Node.js 24 or newer.
This package is the CLI only; the gateway ships as the container image `ghcr.io/divyanshi-sachan/pulsegate`.

License: Apache-2.0.
