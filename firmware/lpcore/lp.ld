/* LP-core image layout (docs/design/lp-core.md). The C6 has no LP ROM: the LP
 * core resets to LP SRAM base + 0x80, after a 0x80-byte vector table. The HP
 * app's memory.ld (lp_memory_ld.py) starts its own LP SRAM use (RTC data +
 * the RTC heap) at LP_RESERVE, so [base, base + LP_RESERVE) is this image's:
 * code, data, bss, stack and, in the last 64 B, the HP<->LP mailbox. */
LP_RESERVE = 0x3E00;
MEMORY
{
    vector_table(RX) : ORIGIN = 0x50000000, LENGTH = 0x80
    ram(RWX)         : ORIGIN = 0x50000080, LENGTH = 0x3E00 - 0x80 - 0x40
    shared(RW)       : ORIGIN = 0x50000000 + 0x3E00 - 0x40, LENGTH = 0x40
}
ENTRY(lp_reset)
SECTIONS
{
    .vector.text : { __mtvec_base = .; KEEP(*(.init.vector)) } > vector_table
    .text : { KEEP(*(.text.vectors)) *(.text .text.*) } > ram
    .rodata ALIGN(4) : { *(.rodata .rodata.* .srodata .srodata.*) } > ram
    .data ALIGN(4) : { *(.data .data.* .sdata .sdata.*) } > ram
    .bss ALIGN(4) (NOLOAD) : { *(.bss .bss.* .sbss .sbss.*) *(COMMON) } > ram
    __image_end = .;
    __stack_top = ORIGIN(ram) + LENGTH(ram);
    .shared (NOLOAD) : { KEEP(*(.shared)) } > shared
    /DISCARD/ : { *(.eh_frame*) *(.riscv.attributes) }
}
