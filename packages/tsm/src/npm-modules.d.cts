declare module "@npmcli/config" {
  type Definitions = { readonly [key: string]: object };

  class Config {
    constructor(options: {
      readonly definitions: Definitions;
      readonly shorthands: object;
      readonly flatten: object;
      readonly nerfDarts: readonly string[];
      readonly npmPath: string;
      readonly argv: readonly string[];
      readonly cwd: string;
    });
    load(): Promise<void>;
    readonly localPrefix: string;
    readonly parsedArgv: {
      readonly remain: readonly string[];
      readonly original: readonly string[];
    };
    getUnknownConfigs(where: "cli"): readonly { readonly key: string }[];
    get(key: "workspace"): readonly string[];
    get(key: "workspaces"): boolean | null;
    get(key: "include-workspace-root"): boolean;
    get(key: "usage" | "release" | "static"): boolean;
    get(key: "profile"): string | null;
  }
  export = Config;
}

declare module "@npmcli/map-workspaces" {
  function mapWorkspaces(options: { readonly cwd: string; readonly pkg: object }): Promise<Map<string, string>>;
  export = mapWorkspaces;
}

declare module "@npmcli/package-json" {
  const packageJson: {
    normalize(path: string): Promise<{ readonly content: { readonly name: string } }>;
  };
  export = packageJson;
}

declare module "@npmcli/config/lib/definitions/index.js" {
  const definitions: {
    readonly definitions: { readonly [key: string]: object };
    readonly shorthands: object;
    readonly flatten: object;
    readonly nerfDarts: readonly string[];
  };
  export = definitions;
}

declare module "@npmcli/config/lib/definitions/definition.js" {
  class Definition {
    constructor(
      key: string,
      definition: {
        readonly default: boolean | string | null;
        readonly type: BooleanConstructor | readonly (StringConstructor | null)[];
        readonly description: string;
      },
    );
  }
  export = Definition;
}

declare module "validate-npm-package-name" {
  function validate(name: string): {
    readonly validForNewPackages: boolean;
    readonly errors?: readonly string[];
    readonly warnings?: readonly string[];
  };
  export = validate;
}
