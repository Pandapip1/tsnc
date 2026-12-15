# Cycles between packages (D195)

The user: "Allow cycles as long as they produce a fixed point." Packages of one workspace may import each other in a cycle, as long as building them reaches a fixed point. The case that raised it is IA8: `packages/intrinsics` owns `IntrinsicDef` and the template LOp (D163, D164), and `packages/tsnc` imports them, while the template LOp is built from tsnc's LIR op types.

This page says what that means for each tool that sees the packages. The choices it raises are CY1 to CY3 in [questions-pending.md](questions-pending.md).

## A fixed point

A build of a cycle reaches a fixed point when building every package of the cycle again, from the outputs of the last build, gives byte-identical outputs. It is the same test as the self-hosting fixed point (D13: stage 2 equals stage 3), applied to one strongly connected component (SCC) of the package graph. A cycle whose builds keep changing never reaches one; that is a build error naming the packages, not something the build repairs.

## npm workspaces

npm accepts cyclic dependencies between workspaces: `npm install` links each workspace into `node_modules` and does not order them. Nothing changes for installs. `package.json` lists the dependency on both sides of the cycle.

## `tsc -b` and project references

`tsc -b` rejects a cycle of project references: TS6202, "Project references may not form a circular graph". Until tsnc builds itself, the bootstrap build is `tsc -b` (D13), so a cycle between packages cannot be expressed as references between their projects. How the bootstrap builds a cycle is CY1.

Type-only imports do not remove the problem: with project references, tsc reads another project's declarations from its output, so the referenced project must be built first, which a cycle forbids.

## tsm's build order

tsm builds every package as a library (D101) and every defined executable from it. Without cycles, packages build in dependency order. With a cycle, there is no order; the packages of an SCC must be built together. How, and what each produces, is CY2 and CY3.

## The self-hosting fixed point

D13's fixed point is unchanged: stage 2 and stage 3 must be byte-identical. A cycle inside the self-host set (intrinsics and tsnc) is built inside each stage by whatever CY2 decides, and the stage outputs are compared as before. If CY2 builds an SCC by iteration, each stage's build of that SCC must itself reach its fixed point before the stage is complete, so a stage is deterministic before stages are compared.
