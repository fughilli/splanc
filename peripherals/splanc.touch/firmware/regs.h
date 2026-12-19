// splanc.touch register map (../REGISTERS.md is the reference; keep the two in step).
#pragma once

#define TOUCH_WHO_AM_I 0x7C
#define TOUCH_FW_VERSION 0x11  // v1.1: address override (commissioning)
#define TOUCH_BASE_ADDR 0x30   // | A3..A0
#define TOUCH_ADDR_MIN 0x30    // the range an address override may take (= the jumpers')
#define TOUCH_ADDR_MAX 0x3F
#define TOUCH_PTC_CH_BM 0x0001 // PA4 = PTC X0/Y0 on the ATtiny1616

#define REG_WHO_AM_I 0x00
#define REG_FW_VERSION 0x01
#define REG_STATUS 0x02
#define REG_EVENTS 0x03
#define REG_TAP_COUNT 0x04
#define REG_ADDRESS 0x05
#define REG_DELTA_H 0x06
#define REG_DELTA_L 0x07
#define REG_SIGNAL_H 0x08
#define REG_SIGNAL_L 0x09
#define REG_REF_H 0x0A
#define REG_REF_L 0x0B
#define REG_PTC_STATE 0x0C
#define REG_UPTIME_S 0x0D
#define REG_TH_IN 0x10
#define REG_TH_OUT 0x11
#define REG_GAIN 0x12
#define REG_LONG_PRESS 0x13
#define REG_NEW_ADDRESS 0x14  // RW: the address CMD_SET_ADDRESS moves to
#define REG_JUMPER_ADDRESS 0x15  // R: what the A3..A0 jumpers select
#define REG_CAL_ERRORS 0x16  // R: calibration errors since power-up (each one is retried), wraps
#define REG_COMMAND 0x1F

#define ST_TOUCHED 0x01
#define ST_CALIBRATED 0x02
#define ST_CAL_ERROR 0x04
#define ST_ADDR_OVERRIDE 0x20  // the address comes from EEPROM (set by command), not the jumpers
#define ST_SETTINGS_DEFAULT 0x40
#define ST_SETTINGS_SAVED 0x80

#define EV_TOUCH_DOWN 0x01
#define EV_RELEASE 0x02
#define EV_LONG_PRESS 0x04

#define CMD_SAVE 0xA5
#define CMD_DEFAULTS 0x5A
#define CMD_RECAL 0xC1
#define CMD_RESET 0xB0
#define CMD_SET_ADDRESS 0x3A    // move to NEW_ADDRESS (saved; applies at once)
#define CMD_CLEAR_ADDRESS 0x3B  // forget the override: back to the jumpers' address
#define CMD_ENTER_BOOTLOADER 0xB1  // reset into the I2C bootloader (firmware update)
#define TOUCH_EE_ADDR_MAGIC 0xA7

#define TOUCH_DEFAULT_TH_IN 20
#define TOUCH_DEFAULT_TH_OUT 10
#define TOUCH_DEFAULT_GAIN 0x04  // analog 1x, digital 16x (the PTC library's selfcap default)
#define TOUCH_DEFAULT_LONG_PRESS 20  // x 50 ms = 1 s
#define TOUCH_EE_MAGIC 0x7C
