	.text
	.globl foo_v1, foo_v2
	.type foo_v1,@function
	.type foo_v2,@function
foo_v1:	movl $1, %eax
	ret
foo_v2:	movl $2, %eax
	ret
	.symver foo_v1, foo@V1
	.symver foo_v2, foo@@V2
