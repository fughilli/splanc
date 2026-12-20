// splanc.touch firmware: one PTC self-capacitance button served over I2C.
// Register map: ../REGISTERS.md. Target: ATtiny1616 at 10 MHz (20 MHz osc / 2), 3.3 V.
//
// Never touch PA0: it is the UPDI pad, and the board cannot apply the 12 V pulse that
// recovers a chip whose UPDI pin was turned into GPIO or RESET. Nothing here writes the
// fuses, and every PORTA access below names its pins explicitly.
#include <avr/eeprom.h>
#include <avr/interrupt.h>
#include <avr/io.h>
#include <avr/wdt.h>
#include <stdbool.h>
#include <stdint.h>
#include <util/atomic.h>

#include "eeprom_layout.h"
#include "ptc_touch.h"
#include "regs.h"

// ptc_touch.h defines its accessors as C99 `inline` (written for Arduino's C++ build) and
// no file instantiates them: these declarations emit the one external copy of each that a
// non-inlined call links against.
extern inline uint8_t ptc_add_selfcap_node(cap_sensor_t *node, const ptc_ch_bm_t yCh, const ptc_ch_bm_t xCh);
extern inline uint8_t ptc_get_node_touched(cap_sensor_t *node);
extern inline int16_t ptc_get_node_delta(cap_sensor_t *node);
extern inline uint8_t ptc_node_request_recal(cap_sensor_t *node);

// -- time: TCB0 periodic interrupt at 1 kHz -------------------------------------------------
static volatile uint16_t g_ms;  // wraps every 65.5 s; the PTC library wants a 16-bit ms clock
static volatile uint8_t g_uptime_s;
static uint16_t g_ms_in_s;

ISR(TCB0_INT_vect) {
  TCB0.INTFLAGS = TCB_CAPT_bm;
  g_ms++;
  if (++g_ms_in_s >= 1000) {
    g_ms_in_s = 0;
    g_uptime_s++;
  }
}

static uint16_t millis16(void) {
  uint16_t t;
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { t = g_ms; }
  return t;
}

static void clock_init(void) {
  // The factory fuse runs the 20 MHz oscillator divided by 6. Divide by 2 instead: 10 MHz is
  // inside the ATtiny1616's 2.7 V rating, with margin at 3.3 V.
  _PROTECTED_WRITE(CLKCTRL.MCLKCTRLB, CLKCTRL_PDIV_2X_gc | CLKCTRL_PEN_bm);
  TCB0.CCMP = (F_CPU / 1000UL) - 1;
  TCB0.INTCTRL = TCB_CAPT_bm;
  TCB0.CTRLB = TCB_CNTMODE_INT_gc;
  TCB0.CTRLA = TCB_CLKSEL_CLKDIV1_gc | TCB_ENABLE_bm;
}

// -- settings (EEPROM) --------------------------------------------------------------------
typedef struct {
  uint8_t magic;  // TOUCH_EE_MAGIC
  uint8_t th_in;
  uint8_t th_out;
  uint8_t gain;
  uint8_t long_press;
  uint8_t check;  // XOR of the bytes above, ^ 0xFF
} settings_t;

// Fixed EEPROM places (eeprom_layout.h): the bootloader reads the address record too.
#define ee_settings (*(settings_t *)EE_SETTINGS)

// The address override (commissioning, REGISTERS.md): its own EEPROM record, so the
// settings record keeps its v1.0 layout.
typedef struct {
  uint8_t magic;  // TOUCH_EE_ADDR_MAGIC
  uint8_t addr;   // TOUCH_ADDR_MIN..TOUCH_ADDR_MAX
  uint8_t check;  // addr ^ 0xFF
} addr_record_t;

#define ee_addr (*(addr_record_t *)EE_ADDR_REC)
static settings_t g_set;
static volatile uint8_t g_status;

static uint8_t settings_check(const settings_t *s) {
  return (uint8_t)(s->magic ^ s->th_in ^ s->th_out ^ s->gain ^ s->long_press ^ 0xFF);
}

static void settings_defaults(settings_t *s) {
  s->magic = TOUCH_EE_MAGIC;
  s->th_in = TOUCH_DEFAULT_TH_IN;
  s->th_out = TOUCH_DEFAULT_TH_OUT;
  s->gain = TOUCH_DEFAULT_GAIN;
  s->long_press = TOUCH_DEFAULT_LONG_PRESS;
  s->check = settings_check(s);
}

static void settings_load(void) {
  eeprom_read_block(&g_set, &ee_settings, sizeof g_set);
  if (g_set.magic != TOUCH_EE_MAGIC || g_set.check != settings_check(&g_set)) {
    settings_defaults(&g_set);
    g_status |= ST_SETTINGS_DEFAULT;
  }
}

static bool settings_save(void) {
  g_set.magic = TOUCH_EE_MAGIC;
  g_set.check = settings_check(&g_set);
  eeprom_update_block(&g_set, &ee_settings, sizeof g_set);
  settings_t back;
  eeprom_read_block(&back, &ee_settings, sizeof back);
  for (uint8_t i = 0; i < sizeof back; i++) {
    if (((const uint8_t *)&back)[i] != ((const uint8_t *)&g_set)[i]) return false;
  }
  return true;
}

// -- the touch node -------------------------------------------------------------------------
static cap_sensor_t g_node;
static volatile uint8_t g_events;     // EVENTS, cleared when read over I2C
static volatile uint8_t g_taps;
static volatile bool g_apply;         // settings changed over I2C: apply them in the main loop
static volatile uint8_t g_command;    // a COMMAND byte waiting for the main loop
static uint16_t g_down_at;
static bool g_long_sent;
static volatile uint8_t g_cal_errors;
static uint16_t g_default_cc;  // the node's compensation as the library first set it
static uint16_t g_cal_error_at;

// Restart calibration from scratch. The PTC library marks a node whose calibration failed
// (Cc out of range, e.g. a hand or the programming probe on the board at power-up, or a
// module plugged in mid-handling) with state.error and never measures it again; its own
// recalibration request doesn't clear that. So: clear it, put the compensation back to the
// library's default, recalibrate.
static void recal_node(void) {
  g_node.state.error = 0;
  g_node.hw_compCaps = g_default_cc;
  ptc_node_request_recal(&g_node);
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { g_status &= (uint8_t)~(ST_CALIBRATED | ST_CAL_ERROR); }
}

static void node_apply_settings(void) {
  uint8_t ag = g_set.gain >> 4, dg = g_set.gain & 0x0F;
  if (ag > 5) ag = 5;
  if (dg > 6) dg = 6;
  g_set.gain = (uint8_t)((ag << 4) | dg);
  ptc_node_set_gain(&g_node, ag, dg);
  if (g_set.th_out >= g_set.th_in) g_set.th_out = g_set.th_in > 1 ? g_set.th_in / 2 : 0;
  ptc_node_set_thresholds(&g_node, g_set.th_in, g_set.th_out);
}

// Called from ptc_process() in the main loop. The TWI interrupt clears EVENTS and reads
// STATUS, so every read-modify-write here runs with interrupts off.
void ptc_event_callback(const ptc_cb_event_t ev, cap_sensor_t *node) {
  (void)node;
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) {
    if (ev == PTC_CB_EVENT_TOUCH_DETECT) {
      g_events |= EV_TOUCH_DOWN;
      g_taps++;
      g_down_at = g_ms;
      g_long_sent = false;
    } else if (ev == PTC_CB_EVENT_TOUCH_RELEASE) {
      g_events |= EV_RELEASE;
    } else if ((ev & 0xF0) == PTC_CB_EVENT_CONV_CALIB) {
      // 0x40 = calibrated; 0x41/0x43/0x45/0x49 = a calibration error (Cc low/high/timeout).
      if (ev != PTC_CB_EVENT_CONV_CALIB) {
        g_status = (uint8_t)((g_status | ST_CAL_ERROR) & ~ST_CALIBRATED);
        g_cal_errors++;
        g_cal_error_at = g_ms;  // retried from the main loop (recal_node) after 1 s
      } else {
        g_status = (uint8_t)((g_status | ST_CALIBRATED) & ~ST_CAL_ERROR);
      }
    }
  }
}

// -- address jumpers ------------------------------------------------------------------------
// A0 = PC3, A1 = PA1, A2 = PA2, A3 = PA3. Input with pull-up; a soldered jumper pulls the pin
// to GND and reads as bit = 1. Only these pins' PINnCTRL are written (never PA0's).
static uint8_t read_address(void) {
  PORTC.DIRCLR = PIN3_bm;
  PORTA.DIRCLR = PIN1_bm | PIN2_bm | PIN3_bm;
  PORTC.PIN3CTRL = PORT_PULLUPEN_bm;
  PORTA.PIN1CTRL = PORT_PULLUPEN_bm;
  PORTA.PIN2CTRL = PORT_PULLUPEN_bm;
  PORTA.PIN3CTRL = PORT_PULLUPEN_bm;
  for (volatile uint16_t i = 0; i < 2000; i++) {
  }  // ~1 ms for the pull-ups to charge the pads
  uint8_t a = 0;
  if (!(PORTC.IN & PIN3_bm)) a |= 1;
  if (!(PORTA.IN & PIN1_bm)) a |= 2;
  if (!(PORTA.IN & PIN2_bm)) a |= 4;
  if (!(PORTA.IN & PIN3_bm)) a |= 8;
  // Leave the pull-ups on: an open jumper then never floats.
  return (uint8_t)(TOUCH_BASE_ADDR | a);
}

static uint8_t g_addr;           // the address the TWI client answers on
static uint8_t g_jumper_addr;    // what the A3..A0 jumpers select
static volatile uint8_t g_new_addr = TOUCH_BASE_ADDR;  // NEW_ADDRESS

static bool addr_valid(uint8_t a) { return a >= TOUCH_ADDR_MIN && a <= TOUCH_ADDR_MAX; }

// The saved override, or 0 when there is none (or the record is damaged).
static uint8_t addr_override_load(void) {
  addr_record_t r;
  eeprom_read_block(&r, &ee_addr, sizeof r);
  if (r.magic != TOUCH_EE_ADDR_MAGIC || r.check != (uint8_t)(r.addr ^ 0xFF) || !addr_valid(r.addr)) return 0;
  return r.addr;
}

static bool addr_override_save(uint8_t a) {
  addr_record_t r = {TOUCH_EE_ADDR_MAGIC, a, (uint8_t)(a ^ 0xFF)};
  eeprom_update_block(&r, &ee_addr, sizeof r);
  return addr_override_load() == a;
}

static void addr_override_clear(void) {
  addr_record_t r = {0xFF, 0xFF, 0xFF};
  eeprom_update_block(&r, &ee_addr, sizeof r);
}

// -- the register file (I2C side; runs in the TWI interrupt) -------------------------------
// The 16-bit values are copied once per read transaction (at its first byte), so the high
// and low bytes of DELTA / SIGNAL / REFERENCE always come from the same measurement.
static uint16_t s_delta, s_signal, s_ref;

static void snapshot(void) {
  s_delta = (uint16_t)ptc_get_node_delta(&g_node);
  s_signal = g_node.sensorData;
  s_ref = g_node.reference;
}

static uint8_t reg_read(uint8_t r) {
  switch (r) {
    case REG_WHO_AM_I: return TOUCH_WHO_AM_I;
    case REG_FW_VERSION: return TOUCH_FW_VERSION;
    case REG_STATUS: return (uint8_t)(g_status | (ptc_get_node_touched(&g_node) ? ST_TOUCHED : 0));
    case REG_EVENTS: {
      uint8_t e = g_events;
      g_events = 0;  // clear on read (we are in the ISR; the main loop sets bits atomically)
      return e;
    }
    case REG_TAP_COUNT: return g_taps;
    case REG_ADDRESS: return g_addr;
    case REG_NEW_ADDRESS: return g_new_addr;
    case REG_JUMPER_ADDRESS: return g_jumper_addr;
    case REG_CAL_ERRORS: return g_cal_errors;
    case REG_DELTA_H: return (uint8_t)(s_delta >> 8);
    case REG_DELTA_L: return (uint8_t)s_delta;
    case REG_SIGNAL_H: return (uint8_t)(s_signal >> 8);
    case REG_SIGNAL_L: return (uint8_t)s_signal;
    case REG_REF_H: return (uint8_t)(s_ref >> 8);
    case REG_REF_L: return (uint8_t)s_ref;
    case REG_PTC_STATE: return g_node.stateMachine;
    case REG_UPTIME_S: return g_uptime_s;
    case REG_TH_IN: return g_set.th_in;
    case REG_TH_OUT: return g_set.th_out;
    case REG_GAIN: return g_set.gain;
    case REG_LONG_PRESS: return g_set.long_press;
    default: return 0;
  }
}

static void reg_write(uint8_t r, uint8_t v) {
  switch (r) {
    case REG_TH_IN: g_set.th_in = v; g_apply = true; break;
    case REG_TH_OUT: g_set.th_out = v; g_apply = true; break;
    case REG_GAIN: g_set.gain = v; g_apply = true; break;
    case REG_LONG_PRESS: g_set.long_press = v; break;
    case REG_NEW_ADDRESS: g_new_addr = v; break;
    case REG_COMMAND: g_command = v; break;
    default: break;  // read-only or undefined: ignored
  }
}

// -- TWI0 client ------------------------------------------------------------------------------
static uint8_t g_ptr;
static bool g_first_write;  // the next written byte is the register pointer
static bool g_first_read;   // no byte of this read sent yet (RXACK is not the host's yet)

ISR(TWI0_TWIS_vect) {
  uint8_t s = TWI0.SSTATUS;
  if (s & (TWI_COLL_bm | TWI_BUSERR_bm)) {
    TWI0.SSTATUS = TWI_COLL_bm | TWI_BUSERR_bm;
    TWI0.SCTRLB = TWI_SCMD_NOACT_gc;
    return;
  }
  if (s & TWI_APIF_bm) {
    if (s & TWI_AP_bm) {  // our address (a START or a repeated START)
      g_first_write = true;
      g_first_read = true;
      TWI0.SCTRLB = TWI_ACKACT_ACK_gc | TWI_SCMD_RESPONSE_gc;
    } else {  // STOP
      TWI0.SCTRLB = TWI_SCMD_COMPTRANS_gc;
    }
    return;
  }
  if (s & TWI_DIF_bm) {
    if (s & TWI_DIR_bm) {  // the host reads
      if (!g_first_read && (s & TWI_RXACK_bm)) {  // it NACKed the last byte: done
        TWI0.SCTRLB = TWI_SCMD_COMPTRANS_gc;
        return;
      }
      if (g_first_read) snapshot();
      g_first_read = false;
      TWI0.SDATA = reg_read(g_ptr++);
      TWI0.SCTRLB = TWI_SCMD_RESPONSE_gc;
    } else {  // the host writes
      uint8_t b = TWI0.SDATA;
      if (g_first_write) {
        g_ptr = b;
        g_first_write = false;
      } else {
        reg_write(g_ptr++, b);
      }
      TWI0.SCTRLB = TWI_ACKACT_ACK_gc | TWI_SCMD_RESPONSE_gc;
    }
  }
}

// Answer on `addr` from the next START. Called from the main loop, after the transaction
// that carried the command has ended: the host saw it ACKed at the old address.
static void twi_set_address(uint8_t addr) {
  for (uint16_t i = 0; i < 2000 && (TWI0.SSTATUS & TWI_CLKHOLD_bm); i++) {
  }
  TWI0.SADDR = (uint8_t)(addr << 1);
}

static void twi_init(uint8_t addr) {
  // PB0 SCL, PB1 SDA: the default TWI0 pins (PORTMUX TWI0 = 0). The board's 2.2k pull-ups
  // (or the host's) hold the lines; no internal pull-ups.
  TWI0.CTRLA = TWI_SDAHOLD_50NS_gc;
  TWI0.SADDR = (uint8_t)(addr << 1);
  TWI0.SCTRLA = TWI_DIEN_bm | TWI_APIEN_bm | TWI_PIEN_bm | TWI_ENABLE_bm;
}

// -- main ---------------------------------------------------------------------------------------
static void run_command(uint8_t c) {
  switch (c) {
    case CMD_SAVE:
      if (settings_save()) {
        g_status = (uint8_t)((g_status | ST_SETTINGS_SAVED) & ~ST_SETTINGS_DEFAULT);
      } else {
        g_status &= (uint8_t)~ST_SETTINGS_SAVED;
      }
      break;
    case CMD_DEFAULTS:
      settings_defaults(&g_set);
      node_apply_settings();
      break;
    case CMD_RECAL:
      recal_node();
      break;
    case CMD_RESET:
      _PROTECTED_WRITE(RSTCTRL.SWRR, RSTCTRL_SWRE_bm);
      break;
    case CMD_ENTER_BOOTLOADER:
      // The bootloader (BOOT section) stays when it finds this flag after the reset.
      eeprom_update_byte((uint8_t *)EE_BOOT_REQUEST, BOOT_REQUEST_MAGIC);
      eeprom_busy_wait();
      _PROTECTED_WRITE(RSTCTRL.SWRR, RSTCTRL_SWRE_bm);
      break;
    case CMD_SET_ADDRESS: {
      uint8_t a = g_new_addr;
      if (addr_valid(a) && addr_override_save(a)) {
        g_addr = a;
        g_status |= ST_ADDR_OVERRIDE;
        twi_set_address(a);
      }
      break;
    }
    case CMD_CLEAR_ADDRESS:
      addr_override_clear();
      g_addr = g_jumper_addr;
      g_status &= (uint8_t)~ST_ADDR_OVERRIDE;
      twi_set_address(g_addr);
      break;
    default: break;
  }
}

int main(void) {
  clock_init();
  settings_load();
  g_jumper_addr = read_address();
  {
    uint8_t o = addr_override_load();
    g_addr = o ? o : g_jumper_addr;
    if (o) g_status |= ST_ADDR_OVERRIDE;
  }
  g_new_addr = g_addr;
  ptc_add_selfcap_node(&g_node, TOUCH_PTC_CH_BM, 0);  // PA4 = PTC X0/Y0
  g_default_cc = g_node.hw_compCaps;
  node_apply_settings();
  twi_init(g_addr);
  sei();

  for (;;) {
    ptc_process(millis16());

    bool apply;
    uint8_t cmd;
    ATOMIC_BLOCK(ATOMIC_RESTORESTATE) {
      apply = g_apply;
      g_apply = false;
      cmd = g_command;
      g_command = 0;
    }
    if (apply) node_apply_settings();
    if (cmd) run_command(cmd);

    // A failed calibration is retried every second until one succeeds (the module was
    // being handled or plugged in: hot-plug at any time must end up working).
    if ((g_status & ST_CAL_ERROR) && (uint16_t)(millis16() - g_cal_error_at) >= 1000u) recal_node();

    // Long press: once per touch, after LONG_PRESS x 50 ms held.
    if (g_set.long_press && !g_long_sent && ptc_get_node_touched(&g_node) &&
        (uint16_t)(millis16() - g_down_at) >= (uint16_t)g_set.long_press * 50u) {
      ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { g_events |= EV_LONG_PRESS; }
      g_long_sent = true;
    }
  }
}
