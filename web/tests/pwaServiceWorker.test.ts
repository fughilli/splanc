/**
 * Service-worker registration gate (src/ui/app/pwa.ts): register on any secure
 * context (https, or Chrome's secure http://localhost), but never from the dev
 * server or under the HITL app-driver (`?driver=`), whose random-port localhost
 * origins would leave one SW per rig run on the phone.
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { installFakeDom } from "./fakeDom";

installFakeDom();

import { shouldRegisterServiceWorker } from "../src/ui/app/pwa";

test("a secure production load registers (https or localhost)", () => {
  assert.equal(shouldRegisterServiceWorker({ secureContext: true, dev: false, search: "" }), true);
  assert.equal(
    shouldRegisterServiceWorker({ secureContext: true, dev: false, search: "?source=pwa" }),
    true,
  );
});

test("an insecure context (plain LAN http) never registers", () => {
  assert.equal(shouldRegisterServiceWorker({ secureContext: false, dev: false, search: "" }), false);
});

test("the dev server never registers", () => {
  assert.equal(shouldRegisterServiceWorker({ secureContext: true, dev: true, search: "" }), false);
});

test("HITL driver mode never registers", () => {
  assert.equal(
    shouldRegisterServiceWorker({
      secureContext: true,
      dev: false,
      search: "?driver=ws%3A%2F%2F127.0.0.1%3A41234",
    }),
    false,
  );
  assert.equal(
    shouldRegisterServiceWorker({ secureContext: true, dev: false, search: "?demo=x&driver=ws://h:1" }),
    false,
  );
});
