export const pageBytes = 65536;
export const greeting = "hello from the shim\n";
export const report = "1 cell survived\n";

const bytes = (text: string): string =>
  [...Buffer.from(text, "utf8")].map((byte) => `\\${byte.toString(16).padStart(2, "0").toUpperCase()}`).join("");

export const program = (survivors: number, entry = "main", cSizeT: "i64" | "i32" = "i64"): string => `
@greeting = private constant [${Buffer.byteLength(greeting)} x i8] c"${bytes(greeting)}"
@report = private constant [${Buffer.byteLength(report)} x i8] c"${bytes(report)}"

declare i32 @tsm_write(i32, ptr, ${cSizeT}, ptr)
declare ptr @tsm_pages_map(${cSizeT})
declare i32 @tsm_pages_unmap(ptr, ${cSizeT})
declare void @tsm_exit(i32) noreturn
declare void @llvm.memset.p0.${cSizeT}(ptr, i8, ${cSizeT}, i1)

define i32 @${entry}(i32 %argc, ptr %argv) {
entry:
  %written = alloca ${cSizeT}
  %wrote = call i32 @tsm_write(i32 1, ptr @greeting, ${cSizeT} ${Buffer.byteLength(greeting)}, ptr %written)
  %page = call ptr @tsm_pages_map(${cSizeT} 1)
  %mapFailed = icmp eq ptr %page, null
  br i1 %mapFailed, label %fail, label %fill

fill:
  call void @llvm.memset.p0.${cSizeT}(ptr %page, i8 120, ${cSizeT} ${pageBytes}, i1 false)
  %wrotePage = call i32 @tsm_write(i32 1, ptr %page, ${cSizeT} ${pageBytes}, ptr %written)
  %unmapped = call i32 @tsm_pages_unmap(ptr %page, ${cSizeT} 1)
  %survivors = add i64 0, ${survivors}
  %leaked = icmp ne i64 %survivors, 0
  br i1 %leaked, label %census, label %clean

census:
  %wroteReport = call i32 @tsm_write(i32 2, ptr @report, ${cSizeT} ${Buffer.byteLength(report)}, ptr %written)
  call void @tsm_exit(i32 70)
  unreachable

clean:
  call void @tsm_exit(i32 0)
  unreachable

fail:
  call void @tsm_exit(i32 1)
  unreachable
}
`;
