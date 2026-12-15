; ModuleID = 'emit.ts'
source_filename = "emit.ts"
target datalayout = "e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128-ni:64"
target triple = "x86_64-unknown-linux-gnu"

@tsnc.ic.0 = private global { i32, i32, [4 x { ptr, i32, i32, ptr, ptr }] } zeroinitializer

define internal ptr addrspace(64) @_ZN3app4emit5run.direct.0Ev(ptr addrspace(64) %0, ptr %1) personality ptr @__gxx_personality_v0 {
entry:
  %2 = alloca [2 x i64], align 8
  br label %b0

b0:                                               ; preds = %entry
  %v0 = phi ptr addrspace(64) [ %0, %entry ]
  %v1 = phi ptr [ %1, %entry ]
  %3 = getelementptr i8, ptr %2, i64 8
  %4 = load double, ptr %3, align 8
  %5 = fcmp uno double %4, %4
  %6 = getelementptr i8, ptr %v1, i64 8
  %7 = load i64, ptr %6, align 8
  %8 = getelementptr i8, ptr %v1, i64 16
  store i64 %7, ptr %8, align 8
  %9 = load ptr, ptr getelementptr inbounds ({ i32, i32, [4 x { ptr, i32, i32, ptr, ptr }] }, ptr @tsnc.ic.0, i32 0, i32 2, i32 3, i32 0), align 8
  call void @rt_quiet(ptr %9)
  %10 = call i32 @puts(ptr %v1)
  br label %b1

b1:                                               ; preds = %b0
  %v7 = phi i32 [ %10, %b0 ]
  %11 = invoke ptr addrspace(64) @rt_may_throw(ptr addrspace(64) %v0)
          to label %b2 unwind label %b3.pad

b3:                                               ; preds = %b3.pad
  %v9 = phi ptr [ %14, %b3.pad ]
  %12 = insertvalue { ptr, i32 } undef, ptr %v9, 0
  resume { ptr, i32 } %12

b2:                                               ; preds = %b1
  %v8 = phi ptr addrspace(64) [ %11, %b1 ]
  ret ptr addrspace(64) %v8

b3.pad:                                           ; preds = %b1
  %13 = landingpad { ptr, i32 }
          cleanup
  %14 = extractvalue { ptr, i32 } %13, 0
  br label %b3
}

declare i32 @__gxx_personality_v0(...)

declare void @rt_quiet(ptr)

declare i32 @puts(ptr)

declare ptr addrspace(64) @rt_may_throw(ptr addrspace(64))
