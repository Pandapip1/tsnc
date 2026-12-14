#include "tsm_shim.h"

#include <errno.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <stdint.h>

static int fits(size_t count) {
  return count > 0 && count <= SIZE_MAX / TSM_PAGE_SIZE;
}

void *tsm_pages_map(size_t count) {
  if (!fits(count)) return NULL;
  mach_vm_address_t address = 0;
  kern_return_t result = mach_vm_map(mach_task_self(), &address, count * TSM_PAGE_SIZE,
                                     TSM_PAGE_SIZE - 1, VM_FLAGS_ANYWHERE, MEMORY_OBJECT_NULL, 0,
                                     FALSE, VM_PROT_READ | VM_PROT_WRITE,
                                     VM_PROT_READ | VM_PROT_WRITE, VM_INHERIT_DEFAULT);
  return result == KERN_SUCCESS ? (void *)(uintptr_t)address : NULL;
}

int32_t tsm_pages_unmap(void *base, size_t count) {
  if (!fits(count) || ((uintptr_t)base & (TSM_PAGE_SIZE - 1)) != 0) return -EINVAL;
  kern_return_t result = mach_vm_deallocate(mach_task_self(), (mach_vm_address_t)(uintptr_t)base,
                                            count * TSM_PAGE_SIZE);
  return result == KERN_SUCCESS ? 0 : -EINVAL;
}
