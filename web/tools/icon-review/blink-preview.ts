import { openAddDevice } from "../../src/ui/screens/addDevice";

// Show the production provisioning sheet after a fixture has been picked.
openAddDevice("ble", undefined, { device: { name: "Living Room" } });
