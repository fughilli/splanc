# splanc.mini underside test lands

All lands are on the bottom side, bare ENIG, no paste. Coordinates are board mm (origin lower-left, seen from the top); mirror x for a fixture seen from below. TP1-TP20 are the canonical MINI-EOL-V1 grid (2.54 mm pitch) and are unchanged. TP21-TP50 were added for commissioning, PD and fault testing; minimum centre pitch between any two lands is 2.54 mm.

| Ref | Net | x | y | Land dia (mm) |
|---|---|---|---|---|
| TP1 | gnd | 48.00 | 48.00 | 1.6 |
| TP2 | gnd | 50.54 | 48.00 | 1.6 |
| TP3 | gnd | 53.08 | 48.00 | 1.6 |
| TP4 | gnd | 55.62 | 48.00 | 1.6 |
| TP5 | +PLED | 48.00 | 45.46 | 1.6 |
| TP6 | +3V3 | 50.54 | 45.46 | 1.6 |
| TP7 | ch0_fault_n | 53.08 | 45.46 | 1.6 |
| TP8 | ch1_fault_n | 55.62 | 45.46 | 1.6 |
| TP9 | LED0_RAIL | 48.00 | 42.92 | 1.6 |
| TP10 | LED1_RAIL | 50.54 | 42.92 | 1.6 |
| TP11 | ch0_data | 53.08 | 42.92 | 1.6 |
| TP12 | ch1_data | 55.62 | 42.92 | 1.6 |
| TP13 | I2C_SDA | 48.00 | 40.38 | 1.6 |
| TP14 | I2C_SCL | 50.54 | 40.38 | 1.6 |
| TP15 | RESET_N (EN) | 53.08 | 40.38 | 1.6 |
| TP16 | boot_n | 55.62 | 40.38 | 1.6 |
| TP17 | user1_n | 48.00 | 37.84 | 1.6 |
| TP18 | user2_n | 50.54 | 37.84 | 1.6 |
| TP19 | uart_txd | 53.08 | 37.84 | 1.6 |
| TP20 | uart_rxd | 55.62 | 37.84 | 1.6 |
| TP21 | VBUS | 11.19 | 28.80 | 2.5 |
| TP22 | VBUS | 5.78 | 19.04 | 2.5 |
| TP23 | gnd | 5.25 | 39.00 | 2.5 |
| TP24 | gnd | 2.33 | 18.72 | 2.5 |
| TP25 | LED0_RAIL | 64.60 | 12.92 | 2.5 |
| TP26 | LED1_RAIL | 64.60 | 31.92 | 2.5 |
| TP27 | gnd | 64.60 | 23.08 | 2.5 |
| TP28 | gnd | 64.60 | 42.08 | 2.5 |
| TP29 | QWIIC_3V3 | 8.60 | 6.20 | 2.5 |
| TP30 | gnd | 8.50 | 16.01 | 2.5 |
| TP31 | VSYS | 20.40 | 20.00 | 2.5 |
| TP32 | +5V | 29.85 | 24.55 | 2.5 |
| TP33 | cc1 | 3.10 | 35.45 | 1.6 |
| TP34 | cc2 | 8.38 | 25.25 | 1.6 |
| TP35 | USB_DP | 8.28 | 29.57 | 1.6 |
| TP36 | USB_DN | 10.60 | 31.94 | 1.6 |
| TP37 | QWIIC_SDA | 9.40 | 10.76 | 1.6 |
| TP38 | QWIIC_SCL | 6.50 | 9.50 | 1.6 |
| TP39 | LED0 data out | 64.60 | 18.00 | 1.6 |
| TP40 | LED1 data out | 64.60 | 37.00 | 1.6 |
| TP41 | QWIIC_EN_N | 15.10 | 3.92 | 1.6 |
| TP42 | QWIIC_FAULT_N | 15.98 | 6.37 | 1.6 |
| TP43 | QWIIC_ALERT_N | 13.24 | 6.41 | 1.6 |
| TP44 | EXP_INT_N | 19.98 | 31.45 | 1.6 |
| TP45 | EXP_RESET_N | 11.74 | 41.99 | 1.6 |
| TP46 | pled_pg | 39.74 | 9.91 | 1.6 |
| TP47 | PLED_SEL_12V | 42.57 | 16.95 | 1.6 |
| TP48 | +3V0A | 32.57 | 49.50 | 1.6 |
| TP49 | led0_en | 26.21 | 29.37 | 1.6 |
| TP50 | led1_en | 43.76 | 38.23 | 1.6 |

## Not accessible

- TPS25730 nSINK_EN and CAP_MIS: pins boxed in under U23, no land. Read sink state on VSYS and over I2C.
- Status LEDs, microphone and IMU interrupt have no land; check them optically / through firmware.
- QWIIC_3V3 has one land (no separate Kelvin sense); LED rails and VBUS each have two.
