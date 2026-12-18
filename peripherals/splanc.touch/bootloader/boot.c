// splanc.touch I2C bootloader: updates the app over the Qwiic bus, no UPDI needed.
// ATtiny1616 with FUSE.BOOTEND = 4: this program is the 1 KB BOOT section (0x0000-0x03FF);
// the app is linked at 0x0400 (APPCODE). Code in BOOT may rewrite APPCODE but never BOOT,
// so an update can't damage the bootloader. Register map: ../REGISTERS.md ("Bootloader").
//
// At reset: run the app unless (a) the app asked for an update (EEPROM flag, set by its
// COMMAND 0xB1 before a software reset), (b) an update was started and never finished
// (EEPROM app state), or (c) there is no app (its reset vector is erased). Otherwise
// answer on the module's own I2C address with WHO_AM_I 0x7D and take pages.
//
// Polled, no interrupts, the reset clock (20 MHz / 6): the TWI client stretches SCL while
// we work, so the host waits rather than losing bytes. Never touches PA0 (UPDI).
#include <avr/io.h>
#include <stdbool.h>
#include <stdint.h>

#include "../firmware/eeprom_layout.h"
#include "../firmware/regs.h"

#define APP_START 0x0400u
#define FLASH_SIZE 0x4000u
#define PAGE 64u

#define BL_WHO_AM_I 0x7D
#define BL_VERSION 0x10

// Bootloader registers (REGISTERS.md).
#define BR_WHO_AM_I 0x00
#define BR_VERSION 0x01
#define BR_STATUS 0x02    // bit0 app present+valid, bit1 entered by request, bit2 last command failed
#define BR_ADDR_H 0x04    // flash byte address of the page (big-endian; page-aligned, >= 0x0400)
#define BR_ADDR_L 0x05
#define BR_DATA 0x06      // write: next page-buffer byte; read: next flash byte from ADDR (no pointer step)
#define BR_FILL 0x07      // bytes written to the page buffer since ADDR was set
#define BR_COMMAND 0x08
#define BR_RESULT 0x09    // last command: 0 ok, 1 bad address, 2 buffer not full, 3 write failed

#define BC_WRITE 0x57     // 'W': erase + write the 64-byte page at ADDR from the buffer
#define BC_BOOT 0x42      // 'B': mark the app valid and start it
#define BC_ABORT 0x41     // 'A': leave without changing the app state (start it if it is valid)

// No avr-libc start files (-nostartfiles): no vector table (nothing here uses interrupts)
// and no crt, to stay inside 1 KB. The reset vector is this code at 0x0000. The CPU resets
// SP to the top of SRAM and SREG to 0; libgcc's __do_clear_bss (.init4) still zeroes .bss.
void boot_init2(void) __attribute__((naked, used, section(".init2")));
void boot_init2(void) { __asm__ __volatile__("clr __zero_reg__"); }
void boot_init9(void) __attribute__((naked, used, section(".init9")));
void boot_init9(void) { __asm__ __volatile__("rjmp main"); }

static uint8_t ee_read(uint8_t off) { return *(volatile uint8_t *)(EEPROM_START + off); }

static void nvm_wait(void) {
  while (NVMCTRL.STATUS & (NVMCTRL_FBUSY_bm | NVMCTRL_EEBUSY_bm)) {
  }
}

static void ee_write(uint8_t off, uint8_t v) {
  if (ee_read(off) == v) return;
  nvm_wait();
  _PROTECTED_WRITE_SPM(NVMCTRL.CTRLA, NVMCTRL_CMD_PAGEBUFCLR_gc);
  nvm_wait();
  *(volatile uint8_t *)(EEPROM_START + off) = v;
  _PROTECTED_WRITE_SPM(NVMCTRL.CTRLA, NVMCTRL_CMD_PAGEERASEWRITE_gc);
  nvm_wait();
}

static bool app_present(void) {
  const volatile uint16_t *v = (const volatile uint16_t *)(MAPPED_PROGMEM_START + APP_START);
  return *v != 0xFFFFu;
}

static void reset(void) { _PROTECTED_WRITE(RSTCTRL.SWRR, RSTCTRL_SWRE_bm); }

static void start_app(void) {
  // Nothing has been set up yet (or it was undone by a reset): jump straight in.
  __asm__ __volatile__("jmp %0" ::"i"(APP_START));
}

// The module's I2C address: the commissioned override in EEPROM, else the jumpers.
static uint8_t module_address(void) {
  uint8_t m = ee_read(EE_ADDR_REC), a = ee_read(EE_ADDR_REC + 1), c = ee_read(EE_ADDR_REC + 2);
  if (m == TOUCH_EE_ADDR_MAGIC && c == (uint8_t)(a ^ 0xFF) && a >= TOUCH_ADDR_MIN && a <= TOUCH_ADDR_MAX) {
    return a;
  }
  PORTC.DIRCLR = PIN3_bm;
  PORTA.DIRCLR = PIN1_bm | PIN2_bm | PIN3_bm;
  PORTC.PIN3CTRL = PORT_PULLUPEN_bm;
  PORTA.PIN1CTRL = PORT_PULLUPEN_bm;
  PORTA.PIN2CTRL = PORT_PULLUPEN_bm;
  PORTA.PIN3CTRL = PORT_PULLUPEN_bm;
  for (volatile uint16_t i = 0; i < 700; i++) {
  }
  uint8_t j = TOUCH_BASE_ADDR;
  if (!(PORTC.IN & PIN3_bm)) j |= 1;
  if (!(PORTA.IN & PIN1_bm)) j |= 2;
  if (!(PORTA.IN & PIN2_bm)) j |= 4;
  if (!(PORTA.IN & PIN3_bm)) j |= 8;
  return j;
}

static uint8_t buf[PAGE];
static uint8_t fill, status, result, ptr;
static uint16_t addr, rd;

static uint8_t reg_read(uint8_t r) {
  switch (r) {
    case BR_WHO_AM_I: return BL_WHO_AM_I;
    case BR_VERSION: return BL_VERSION;
    case BR_STATUS: return status;
    case BR_ADDR_H: return (uint8_t)(addr >> 8);
    case BR_ADDR_L: return (uint8_t)addr;
    case BR_DATA: return rd < FLASH_SIZE ? *(const volatile uint8_t *)(MAPPED_PROGMEM_START + rd++) : 0xFF;
    case BR_FILL: return fill;
    case BR_RESULT: return result;
    default: return 0;
  }
}

static uint8_t pending;  // a COMMAND byte for the main loop

static void reg_write(uint8_t r, uint8_t v) {
  switch (r) {
    case BR_ADDR_H: addr = (uint16_t)((addr & 0x00FF) | ((uint16_t)v << 8)); fill = 0; rd = addr; break;
    case BR_ADDR_L: addr = (uint16_t)((addr & 0xFF00) | v); fill = 0; rd = addr; break;
    case BR_DATA:
      if (fill < PAGE) buf[fill++] = v;
      break;
    case BR_COMMAND: pending = v; break;
    default: break;
  }
}

static void run(uint8_t cmd) {
  if (cmd == BC_WRITE) {
    if (addr < APP_START || addr >= FLASH_SIZE || (addr & (PAGE - 1))) {
      result = 1;
    } else if (fill != PAGE) {
      result = 2;
    } else {
      ee_write(EE_APP_STATE, APP_STATE_UPDATING);  // a cut from here on lands back here
      nvm_wait();
      _PROTECTED_WRITE_SPM(NVMCTRL.CTRLA, NVMCTRL_CMD_PAGEBUFCLR_gc);
      nvm_wait();
      volatile uint8_t *dst = (volatile uint8_t *)(MAPPED_PROGMEM_START + addr);
      for (uint8_t i = 0; i < PAGE; i++) dst[i] = buf[i];
      _PROTECTED_WRITE_SPM(NVMCTRL.CTRLA, NVMCTRL_CMD_PAGEERASEWRITE_gc);
      nvm_wait();
      result = (NVMCTRL.STATUS & NVMCTRL_WRERROR_bm) ? 3 : 0;
      for (uint8_t i = 0; i < PAGE && !result; i++) {
        if (dst[i] != buf[i]) result = 3;
      }
      fill = 0;
      rd = addr;
    }
  } else if (cmd == BC_BOOT) {
    if (app_present()) {
      ee_write(EE_APP_STATE, APP_STATE_VALID);
      ee_write(EE_BOOT_REQUEST, 0xFF);
      reset();
    }
    result = 1;
  } else if (cmd == BC_ABORT) {
    ee_write(EE_BOOT_REQUEST, 0xFF);
    reset();
  }
  status = (uint8_t)((status & ~0x04) | (result ? 0x04 : 0));
}

int main(void) __attribute__((OS_main, used));
int main(void) {
  const bool requested = ee_read(EE_BOOT_REQUEST) == BOOT_REQUEST_MAGIC;
  const bool valid = app_present() && ee_read(EE_APP_STATE) != APP_STATE_UPDATING;
  if (valid && !requested) start_app();
  status = (uint8_t)((valid ? 0x01 : 0) | (requested ? 0x02 : 0));

  TWI0.CTRLA = TWI_SDAHOLD_50NS_gc;
  TWI0.SADDR = (uint8_t)(module_address() << 1);
  // The flag enables make the hardware raise DIF / APIF (address and STOP); global
  // interrupts stay off, so they are only polled.
  TWI0.SCTRLA = TWI_DIEN_bm | TWI_APIEN_bm | TWI_PIEN_bm | TWI_ENABLE_bm;

  bool first_write = false, first_read = false;
  for (;;) {
    uint8_t s = TWI0.SSTATUS;
    if (s & (TWI_COLL_bm | TWI_BUSERR_bm)) {
      TWI0.SSTATUS = TWI_COLL_bm | TWI_BUSERR_bm;
      TWI0.SCTRLB = TWI_SCMD_NOACT_gc;
    } else if (s & TWI_APIF_bm) {
      if (s & TWI_AP_bm) {
        first_write = first_read = true;
        TWI0.SCTRLB = TWI_ACKACT_ACK_gc | TWI_SCMD_RESPONSE_gc;
      } else {
        TWI0.SCTRLB = TWI_SCMD_COMPTRANS_gc;  // STOP: run a command written in it
        if (pending) {
          uint8_t c = pending;
          pending = 0;
          run(c);
        }
      }
    } else if (s & TWI_DIF_bm) {
      if (s & TWI_DIR_bm) {
        if (!first_read && (s & TWI_RXACK_bm)) {
          TWI0.SCTRLB = TWI_SCMD_COMPTRANS_gc;
        } else {
          first_read = false;
          TWI0.SDATA = reg_read(ptr);
          if (ptr != BR_DATA) ptr++;
          TWI0.SCTRLB = TWI_SCMD_RESPONSE_gc;
        }
      } else {
        uint8_t b = TWI0.SDATA;
        if (first_write) {
          ptr = b;
          first_write = false;
        } else {
          reg_write(ptr, b);
          if (ptr != BR_DATA) ptr++;
        }
        TWI0.SCTRLB = TWI_ACKACT_ACK_gc | TWI_SCMD_RESPONSE_gc;
      }
    }
  }
}
