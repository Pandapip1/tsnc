	.text
	.globl _start
_start:	call foo_v2@PLT
	ret
	.symver foo_v2, foo@V2
