mod inference;

use std::fs;
use std::io::{self, IsTerminal, Read};
use std::path::PathBuf;
use std::process::ExitCode;

use cantrip_cli::client;
use cantrip_cli::output;
use clap::{Args, CommandFactory, Parser, Subcommand, ValueEnum};
use serde_json::{Map, Value, json};

#[derive(Debug, Parser)]
#[command(
    name = "cantrip",
    version,
    about = "Control Cantrip from a worker-managed environment",
    long_about = "Control Cantrip-managed worktrees and remote surfaces from a worker-managed environment.\n\nUse normal shell commands for ordinary repository files and Git operations.",
    disable_help_subcommand = true,
    disable_version_flag = true
)]
struct Cli {
    /// Print version information.
    #[arg(
        short = 'v',
        long = "version",
        action = clap::ArgAction::Version
    )]
    // `Version` exits before constructing `Cli`; `Option` keeps Clap from
    // inferring that this otherwise-unread field is a required argument.
    version: Option<bool>,

    /// Print stable JSON for scripts and agents.
    #[arg(long, global = true)]
    json: bool,

    /// Select project context explicitly when the bound lane and cwd differ.
    #[arg(long, global = true, value_enum, default_value_t = ContextSelection::Auto)]
    context: ContextSelection,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Clone, Debug, Eq, PartialEq, ValueEnum)]
enum ContextSelection {
    Auto,
    Cwd,
    Lane,
}

impl ContextSelection {
    fn wire_name(&self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Cwd => "cwd",
            Self::Lane => "lane",
        }
    }
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Connect an external tool to a Cantrip inference endpoint.
    Inference {
        #[command(subcommand)]
        command: inference::Command,
    },
    /// Show the worker connection and inferred project context.
    Status,
    /// Inspect Cantrip from a running Council agent.
    Council {
        #[command(subcommand)]
        command: CouncilCommand,
    },
    /// Read effective Cantrip policies for the current project.
    Policy {
        #[command(subcommand)]
        command: PolicyCommand,
    },
    /// Manage Cantrip-owned Git worktrees.
    Worktree {
        #[command(subcommand)]
        command: WorktreeCommand,
    },
    /// Find Cantrip-managed projects, worktrees, and surfaces.
    Target {
        #[command(subcommand)]
        command: TargetCommand,
    },
    /// Operate an Explorer surface. Use normal shell tools for local files.
    Explorer {
        #[command(subcommand)]
        command: ExplorerCommand,
    },
    /// Read or control a Cantrip Terminal surface.
    Terminal {
        #[command(subcommand)]
        command: TerminalCommand,
    },
    /// Discover services or navigate a Cantrip Browser surface.
    Browser {
        #[command(subcommand)]
        command: BrowserCommand,
    },
    /// Manage project-shared Cantrip Run configurations.
    Run {
        #[command(subcommand)]
        command: RunCommand,
    },
}

#[derive(Debug, Subcommand)]
enum CouncilCommand {
    /// List account resources, settings, and available tools.
    Inventory {
        #[command(subcommand)]
        section: CouncilInventorySection,
        #[arg(long, global = true, default_value_t = 0)]
        cursor: u32,
        #[arg(long, global = true, default_value_t = 25)]
        limit: u32,
    },
}

#[derive(Debug, Subcommand)]
enum CouncilInventorySection {
    /// List projects across the account.
    Projects,
    /// List personal Council agents.
    Agents,
    /// List Agent chats in a project.
    Chats { project_id: String },
    /// List Tasks in a project.
    Tasks { project_id: String },
    /// Show effective account defaults.
    Settings,
    /// List configured model profiles.
    Models,
    /// List policies applied to Council turns.
    Policies,
    /// List managed tools and the Worker’s effective MCP servers.
    Tools,
}

#[derive(Debug, Subcommand)]
enum RunCommand {
    /// List project-shared Run configurations from Primary.
    List,
    /// Show one Run configuration by its stable ID.
    Show { configuration_id: String },
    /// Detect candidate Run configurations from the project.
    Detect {
        /// Limit detection to one project provider.
        #[arg(long, value_enum)]
        provider: Option<RunConfigurationProvider>,
    },
    /// Create a Run configuration from a JSON definition file.
    Create {
        #[arg(long, value_name = "DEFINITION.json")]
        file: PathBuf,
    },
    /// Update a Run configuration from a JSON definition file.
    Update {
        configuration_id: String,
        #[arg(long, value_name = "DEFINITION.json")]
        file: PathBuf,
        /// Current definition revision used for optimistic concurrency.
        #[arg(long)]
        revision: String,
    },
    /// Delete a Run configuration using its current revision.
    Delete {
        configuration_id: String,
        #[arg(long)]
        revision: String,
    },
    /// Start a Run configuration on Primary or an exact worktree ID.
    Start {
        configuration_id: String,
        #[arg(long)]
        worktree: Option<String>,
    },
    /// Restart a Run configuration on Primary or an exact worktree ID.
    Restart {
        configuration_id: String,
        #[arg(long)]
        worktree: Option<String>,
    },
    /// Stop a Run configuration on Primary or an exact worktree ID.
    Stop {
        configuration_id: String,
        #[arg(long)]
        worktree: Option<String>,
    },
    /// Show Run configuration runtime state.
    Status {
        configuration_id: Option<String>,
        #[arg(long)]
        worktree: Option<String>,
    },
    /// Read the bounded terminal tail for a Run configuration runtime.
    Logs {
        configuration_id: String,
        #[arg(long)]
        worktree: Option<String>,
        #[arg(long, default_value_t = 10_000)]
        tail: usize,
    },
    /// Manage write-only project Run configuration secrets.
    Secret {
        #[command(subcommand)]
        command: RunSecretCommand,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, ValueEnum)]
enum RunConfigurationProvider {
    Shell,
    Node,
    Java,
    Dart,
    Flutter,
    Rust,
}

impl RunConfigurationProvider {
    fn wire_name(&self) -> &'static str {
        match self {
            Self::Shell => "shell",
            Self::Node => "node",
            Self::Java => "java",
            Self::Dart => "dart",
            Self::Flutter => "flutter",
            Self::Rust => "rust",
        }
    }
}

#[derive(Debug, Subcommand)]
enum RunSecretCommand {
    /// Encrypt and store a secret value read exactly from stdin.
    Set { reference: String },
}

#[derive(Debug, Subcommand)]
enum PolicyCommand {
    /// List effective policies without their full bodies.
    List,
    /// Read the current full body of an effective policy.
    Read { policy_key: String },
}

#[derive(Debug, Subcommand)]
enum WorktreeCommand {
    /// List the project's worktrees.
    List,
    /// Create a worktree; defaults to a new branch from the current revision.
    Create(WorktreeCreateArgs),
    /// Continue the current chat in an existing worktree.
    Switch { worktree: String },
    /// Show Git status for the current or named worktree.
    Status { worktree: Option<String> },
    /// Release the current secondary worktree and continue on Primary.
    Release,
    /// Remove a clean, unused, agent-created worktree. Its branch is retained.
    Remove { worktree: String },
}

#[derive(Debug, Args)]
struct WorktreeCreateArgs {
    /// Human-readable worktree name.
    name: String,
    /// Explicit name for the new branch; otherwise Cantrip derives one.
    #[arg(long, conflicts_with_all = ["existing", "detach"])]
    branch: Option<String>,
    /// Check out an existing branch.
    #[arg(long, value_name = "BRANCH", conflicts_with_all = ["branch", "detach", "base_revision"])]
    existing: Option<String>,
    /// Create a detached worktree at this revision.
    #[arg(long, value_name = "REVISION", conflicts_with_all = ["branch", "existing", "base_revision"])]
    detach: Option<String>,
    /// Start a new branch from this revision instead of the current revision.
    #[arg(
        long = "base-revision",
        visible_alias = "from",
        value_name = "REVISION"
    )]
    base_revision: Option<String>,
    /// Continue the current chat in the new worktree after creation.
    #[arg(long)]
    switch: bool,
}

#[derive(Clone, Debug, ValueEnum)]
enum TargetKind {
    Project,
    Worker,
    Replica,
    Worktree,
    Chat,
    Terminal,
    Explorer,
    Code,
    Browser,
    RemoteDesktop,
    RemoteSurface,
}

impl TargetKind {
    fn wire_name(&self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Worker => "worker",
            Self::Replica => "replica",
            Self::Worktree => "worktree",
            Self::Chat => "chat",
            Self::Terminal => "terminal",
            Self::Explorer => "explorer",
            Self::Code => "code",
            Self::Browser => "browser",
            Self::RemoteDesktop => "remote-desktop",
            Self::RemoteSurface => "remote-surface",
        }
    }
}

#[derive(Debug, Subcommand)]
enum TargetCommand {
    /// List authorized targets, optionally restricted by kind.
    List {
        #[arg(long)]
        kind: Option<TargetKind>,
    },
    /// Inspect a named target, or the current worktree when omitted.
    Show { target: Option<String> },
}

#[derive(Debug, Args)]
struct SurfaceTarget {
    /// Surface title, full ID, or unique ID prefix.
    #[arg(long)]
    target: Option<String>,
}

#[derive(Debug, Subcommand)]
enum ExplorerCommand {
    /// List a directory on an Explorer surface.
    List {
        #[command(flatten)]
        surface: SurfaceTarget,
        #[arg(default_value = ".")]
        path: String,
    },
    /// Read a text file from an Explorer surface.
    Read {
        #[command(flatten)]
        surface: SurfaceTarget,
        path: String,
    },
    /// Replace a text file using stdin or --file, with concurrency protection.
    Write {
        #[command(flatten)]
        surface: SurfaceTarget,
        path: String,
        /// Read replacement content from a local file instead of stdin.
        #[arg(long, value_name = "FILE")]
        file: Option<PathBuf>,
    },
}

#[derive(Debug, Subcommand)]
enum TerminalCommand {
    /// Print recent terminal scrollback.
    Read {
        #[command(flatten)]
        surface: SurfaceTarget,
    },
    /// Send a command followed by Enter; with no text, read stdin.
    Send {
        #[command(flatten)]
        surface: SurfaceTarget,
        /// Send bytes exactly and do not append Enter.
        #[arg(long)]
        raw: bool,
        #[arg(num_args = 0.., trailing_var_arg = true, allow_hyphen_values = true)]
        text: Vec<String>,
    },
    /// Restart the service owned by a Terminal surface.
    Restart {
        #[command(flatten)]
        surface: SurfaceTarget,
    },
}

#[derive(Debug, Subcommand)]
enum BrowserCommand {
    /// Discover browser services on the selected surface's worker.
    Services {
        #[command(flatten)]
        surface: SurfaceTarget,
    },
    /// Open an HTTP(S) URL, creating a Browser tab when none exists.
    Open {
        #[command(flatten)]
        surface: SurfaceTarget,
        url: String,
    },
}

struct Invocation {
    command: &'static str,
    arguments: Value,
}

fn target_arguments(target: Option<String>) -> Map<String, Value> {
    let mut arguments = Map::new();
    if let Some(target) = target {
        arguments.insert("target".to_string(), Value::String(target));
    }
    arguments
}

fn read_stdin(label: &str) -> Result<String, String> {
    if io::stdin().is_terminal() {
        return Err(format!("{label} needs piped stdin or --file"));
    }
    let mut content = String::new();
    io::stdin()
        .read_to_string(&mut content)
        .map_err(|error| format!("could not read stdin: {error}"))?;
    Ok(content)
}

fn read_json_file(path: &PathBuf) -> Result<Value, String> {
    let content = fs::read_to_string(path)
        .map_err(|error| format!("could not read {}: {error}", path.display()))?;
    serde_json::from_str(&content)
        .map_err(|error| format!("{} is not valid JSON: {error}", path.display()))
}

fn invocation(command: Command) -> Result<Invocation, String> {
    Ok(match command {
        Command::Inference { .. } => return Err("Inference uses the endpoint directly.".into()),
        Command::Status => Invocation {
            command: "status",
            arguments: json!({}),
        },
        Command::Council {
            command:
                CouncilCommand::Inventory {
                    section,
                    cursor,
                    limit,
                },
        } => Invocation {
            command: "council.inventory",
            arguments: match section {
                CouncilInventorySection::Projects => {
                    json!({"section":"projects","cursor":cursor,"limit":limit})
                }
                CouncilInventorySection::Agents => {
                    json!({"section":"agents","cursor":cursor,"limit":limit})
                }
                CouncilInventorySection::Chats { project_id } => {
                    json!({"section":"chats","projectId":project_id,"cursor":cursor,"limit":limit})
                }
                CouncilInventorySection::Tasks { project_id } => {
                    json!({"section":"tasks","projectId":project_id,"cursor":cursor,"limit":limit})
                }
                CouncilInventorySection::Settings => {
                    json!({"section":"settings","cursor":cursor,"limit":limit})
                }
                CouncilInventorySection::Models => {
                    json!({"section":"models","cursor":cursor,"limit":limit})
                }
                CouncilInventorySection::Policies => {
                    json!({"section":"policies","cursor":cursor,"limit":limit})
                }
                CouncilInventorySection::Tools => {
                    json!({"section":"tools","cursor":cursor,"limit":limit})
                }
            },
        },
        Command::Policy { command } => match command {
            PolicyCommand::List => Invocation {
                command: "policy.list",
                arguments: json!({}),
            },
            PolicyCommand::Read { policy_key } => Invocation {
                command: "policy.read",
                arguments: json!({ "key": policy_key }),
            },
        },
        Command::Worktree { command } => match command {
            WorktreeCommand::List => Invocation {
                command: "worktree.list",
                arguments: json!({}),
            },
            WorktreeCommand::Create(args) => {
                let (intent, branch, base_revision) = if let Some(revision) = args.detach {
                    ("detached", None, Some(revision))
                } else if let Some(existing) = args.existing {
                    ("existingBranch", Some(existing), None)
                } else {
                    ("newBranch", args.branch, args.base_revision)
                };
                Invocation {
                    command: "worktree.create",
                    arguments: json!({
                        "name": args.name,
                        "intent": intent,
                        "branch": branch,
                        "baseRevision": base_revision,
                        "switch": args.switch,
                    }),
                }
            }
            WorktreeCommand::Switch { worktree } => Invocation {
                command: "worktree.switch",
                arguments: json!({ "worktree": worktree }),
            },
            WorktreeCommand::Status { worktree } => Invocation {
                command: "worktree.status",
                arguments: json!({ "worktree": worktree }),
            },
            WorktreeCommand::Release => Invocation {
                command: "worktree.release",
                arguments: json!({}),
            },
            WorktreeCommand::Remove { worktree } => Invocation {
                command: "worktree.remove",
                arguments: json!({ "worktree": worktree }),
            },
        },
        Command::Target { command } => match command {
            TargetCommand::List { kind } => Invocation {
                command: "target.list",
                arguments: json!({ "kind": kind.map(|value| value.wire_name()) }),
            },
            TargetCommand::Show { target } => Invocation {
                command: "target.show",
                arguments: json!({ "target": target }),
            },
        },
        Command::Explorer { command } => match command {
            ExplorerCommand::List { surface, path } => {
                let mut arguments = target_arguments(surface.target);
                arguments.insert("path".to_string(), Value::String(path));
                Invocation {
                    command: "explorer.list",
                    arguments: Value::Object(arguments),
                }
            }
            ExplorerCommand::Read { surface, path } => {
                let mut arguments = target_arguments(surface.target);
                arguments.insert("path".to_string(), Value::String(path));
                Invocation {
                    command: "explorer.read",
                    arguments: Value::Object(arguments),
                }
            }
            ExplorerCommand::Write {
                surface,
                path,
                file,
            } => {
                let content = if let Some(file) = file {
                    fs::read_to_string(&file)
                        .map_err(|error| format!("could not read {}: {error}", file.display()))?
                } else {
                    read_stdin("explorer write")?
                };
                let mut arguments = target_arguments(surface.target);
                arguments.insert("path".to_string(), Value::String(path));
                arguments.insert("content".to_string(), Value::String(content));
                Invocation {
                    command: "explorer.write",
                    arguments: Value::Object(arguments),
                }
            }
        },
        Command::Terminal { command } => match command {
            TerminalCommand::Read { surface } => Invocation {
                command: "terminal.read",
                arguments: Value::Object(target_arguments(surface.target)),
            },
            TerminalCommand::Send { surface, raw, text } => {
                let mut data = if text.is_empty() {
                    read_stdin("terminal send")?
                } else {
                    text.join(" ")
                };
                if !raw {
                    data.push('\r');
                }
                let mut arguments = target_arguments(surface.target);
                arguments.insert("data".to_string(), Value::String(data));
                Invocation {
                    command: "terminal.send",
                    arguments: Value::Object(arguments),
                }
            }
            TerminalCommand::Restart { surface } => Invocation {
                command: "terminal.restart",
                arguments: Value::Object(target_arguments(surface.target)),
            },
        },
        Command::Browser { command } => match command {
            BrowserCommand::Services { surface } => Invocation {
                command: "browser.services",
                arguments: Value::Object(target_arguments(surface.target)),
            },
            BrowserCommand::Open { surface, url } => {
                let mut arguments = target_arguments(surface.target);
                arguments.insert("url".to_string(), Value::String(url));
                Invocation {
                    command: "browser.open",
                    arguments: Value::Object(arguments),
                }
            }
        },
        Command::Run { command } => match command {
            RunCommand::List => Invocation {
                command: "run.list",
                arguments: json!({}),
            },
            RunCommand::Show { configuration_id } => Invocation {
                command: "run.show",
                arguments: json!({ "configurationId": configuration_id }),
            },
            RunCommand::Detect { provider } => Invocation {
                command: "run.detect",
                arguments: json!({
                    "provider": provider.map(|value| value.wire_name()),
                }),
            },
            RunCommand::Create { file } => Invocation {
                command: "run.create",
                arguments: json!({ "document": read_json_file(&file)? }),
            },
            RunCommand::Update {
                configuration_id,
                file,
                revision,
            } => Invocation {
                command: "run.update",
                arguments: json!({
                    "configurationId": configuration_id,
                    "document": read_json_file(&file)?,
                    "revision": revision,
                }),
            },
            RunCommand::Delete {
                configuration_id,
                revision,
            } => Invocation {
                command: "run.delete",
                arguments: json!({
                    "configurationId": configuration_id,
                    "revision": revision,
                }),
            },
            RunCommand::Start {
                configuration_id,
                worktree,
            } => Invocation {
                command: "run.start",
                arguments: json!({
                    "configurationId": configuration_id,
                    "worktreeId": worktree,
                }),
            },
            RunCommand::Restart {
                configuration_id,
                worktree,
            } => Invocation {
                command: "run.restart",
                arguments: json!({
                    "configurationId": configuration_id,
                    "worktreeId": worktree,
                }),
            },
            RunCommand::Stop {
                configuration_id,
                worktree,
            } => Invocation {
                command: "run.stop",
                arguments: json!({
                    "configurationId": configuration_id,
                    "worktreeId": worktree,
                }),
            },
            RunCommand::Status {
                configuration_id,
                worktree,
            } => Invocation {
                command: "run.status",
                arguments: json!({
                    "configurationId": configuration_id,
                    "worktreeId": worktree,
                }),
            },
            RunCommand::Logs {
                configuration_id,
                worktree,
                tail,
            } => {
                if !(1..=100_000).contains(&tail) {
                    return Err("--tail must be from 1 to 100000 characters.".to_string());
                }
                Invocation {
                    command: "run.logs",
                    arguments: json!({
                        "configurationId": configuration_id,
                        "worktreeId": worktree,
                        "tail": tail,
                    }),
                }
            }
            RunCommand::Secret { command } => match command {
                RunSecretCommand::Set { reference } => Invocation {
                    command: "run.secret-set",
                    arguments: json!({
                        "reference": reference,
                        "value": read_stdin("run secret set")?,
                    }),
                },
            },
        },
    })
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let Some(command) = cli.command else {
        Cli::command().print_help().expect("write Cantrip CLI help");
        println!();
        return ExitCode::SUCCESS;
    };
    if let Command::Inference { command } = command {
        return match inference::run(command, cli.json) {
            Ok(()) => ExitCode::SUCCESS,
            Err(message) => {
                eprintln!("cantrip: {message}");
                ExitCode::from(2)
            }
        };
    }
    let invocation = match invocation(command) {
        Ok(invocation) => invocation,
        Err(message) => {
            eprintln!("cantrip: {message}");
            return ExitCode::from(2);
        }
    };
    match client::execute(
        invocation.command,
        invocation.arguments,
        cli.context.wire_name(),
    ) {
        Ok(result) => {
            output::render(invocation.command, &result, cli.json);
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("cantrip: {error}");
            ExitCode::from(error.exit_code)
        }
    }
}

#[cfg(test)]
mod tests {
    use clap::{CommandFactory, Parser, error::ErrorKind};

    use super::{Cli, Command, ContextSelection, invocation};

    #[test]
    fn top_level_help_stays_brief_and_layered() {
        let mut output = Vec::new();
        Cli::command()
            .write_long_help(&mut output)
            .expect("render help");
        let help = String::from_utf8(output).expect("UTF-8 help");
        assert!(help.contains("Usage: cantrip [OPTIONS] [COMMAND]"));
        assert!(help.contains("worktree"));
        assert!(help.contains("policy"));
        assert!(help.contains("explorer"));
        assert!(help.contains("run"));
        assert!(help.contains("-v, --version"));
        assert!(help.contains("--context <CONTEXT>"));
        assert!(!help.contains("-V, --version"));
        assert!(!help.contains("--existing"));
        assert!(!help.contains("Surface title, full ID"));
    }

    #[test]
    fn worktree_help_documents_only_worktree_commands() {
        let mut root = Cli::command();
        let worktree = root
            .find_subcommand_mut("worktree")
            .expect("worktree command");
        let help = worktree.render_long_help().to_string();
        assert!(help.contains("create"));
        assert!(help.contains("release"));
        assert!(!help.contains("browser services"));
    }

    #[test]
    fn worktree_base_revision_matches_the_mcp_field_name() {
        for flag in ["--base-revision", "--from"] {
            let parsed = Cli::try_parse_from([
                "cantrip",
                "worktree",
                "create",
                "Schema parity",
                flag,
                "main",
            ])
            .expect("parse worktree base revision");
            let request =
                invocation(parsed.command.expect("worktree command")).expect("build invocation");
            assert_eq!(request.arguments["baseRevision"], "main");
        }
        let mut root = Cli::command();
        let create = root
            .find_subcommand_mut("worktree")
            .expect("worktree command")
            .find_subcommand_mut("create")
            .expect("worktree create command");
        let help = create.render_long_help().to_string();
        assert!(help.contains("--base-revision <REVISION>"));
        assert!(help.contains("[alias: --from]"));
    }

    #[test]
    fn lowercase_v_is_the_only_short_version_flag() {
        let version = Cli::try_parse_from(["cantrip", "-v"]).expect_err("display version");
        assert_eq!(version.kind(), ErrorKind::DisplayVersion);
        assert!(version.to_string().contains(env!("CARGO_PKG_VERSION")));

        let uppercase = Cli::try_parse_from(["cantrip", "-V"]).expect_err("reject -V");
        assert_eq!(uppercase.kind(), ErrorKind::UnknownArgument);
    }

    #[test]
    fn version_flag_is_not_required_by_real_commands() {
        let root = Cli::try_parse_from(["cantrip"]).expect("parse root command");
        assert!(root.command.is_none());
        assert_eq!(root.version, None);

        for arguments in [
            &["cantrip", "status"][..],
            &["cantrip", "status", "--json"][..],
            &["cantrip", "policy", "list"][..],
            &["cantrip", "policy", "read", "manual-change-protocol"][..],
            &["cantrip", "worktree", "list"][..],
            &["cantrip", "target", "list"][..],
            &["cantrip", "explorer", "list"][..],
            &["cantrip", "terminal", "read"][..],
            &["cantrip", "browser", "services"][..],
            &["cantrip", "run", "list"][..],
            &["cantrip", "run", "show", "run-app"][..],
            &["cantrip", "run", "detect", "--provider", "rust"][..],
            &["cantrip", "run", "start", "run-app"][..],
            &["cantrip", "run", "restart", "run-app"][..],
            &["cantrip", "run", "status"][..],
            &["cantrip", "run", "logs", "run-app"][..],
            &["cantrip", "run", "stop", "run-app"][..],
            &["cantrip", "run", "secret", "set", "DATABASE_URL"][..],
        ] {
            Cli::try_parse_from(arguments).unwrap_or_else(|error| {
                panic!("failed to parse {arguments:?} without -v: {error}")
            });
        }
    }

    #[test]
    fn context_selection_is_global_and_explicit() {
        let before = Cli::try_parse_from(["cantrip", "--context", "cwd", "run", "list"])
            .expect("parse context before command");
        let after = Cli::try_parse_from(["cantrip", "run", "status", "--context", "lane"])
            .expect("parse context after command");
        assert_eq!(before.context, ContextSelection::Cwd);
        assert_eq!(after.context, ContextSelection::Lane);
    }

    #[test]
    fn run_commands_use_stable_wire_names() {
        for (arguments, expected) in [
            (&["cantrip", "run", "list"][..], "run.list"),
            (&["cantrip", "run", "show", "run-app"][..], "run.show"),
            (&["cantrip", "run", "detect"][..], "run.detect"),
            (&["cantrip", "run", "start", "run-app"][..], "run.start"),
            (&["cantrip", "run", "restart", "run-app"][..], "run.restart"),
            (&["cantrip", "run", "status"][..], "run.status"),
            (&["cantrip", "run", "logs", "run-app"][..], "run.logs"),
            (&["cantrip", "run", "stop", "run-app"][..], "run.stop"),
        ] {
            let cli = Cli::try_parse_from(arguments).expect("parse run command");
            let invocation =
                invocation(cli.command.expect("run command")).expect("build run invocation");
            assert_eq!(invocation.command, expected);
        }

        let targeted = Cli::try_parse_from([
            "cantrip",
            "run",
            "restart",
            "run-app",
            "--worktree",
            "00000000-0000-0000-0000-000000000001",
        ])
        .expect("parse targeted restart");
        let invocation = invocation(targeted.command.expect("run restart"))
            .expect("build targeted restart invocation");
        assert_eq!(invocation.arguments["configurationId"], "run-app");
        assert_eq!(
            invocation.arguments["worktreeId"],
            "00000000-0000-0000-0000-000000000001"
        );
    }

    #[test]
    fn policy_commands_use_the_stable_wire_names() {
        let list = Cli::try_parse_from(["cantrip", "policy", "list"]).expect("parse policy list");
        let read = Cli::try_parse_from([
            "cantrip",
            "--json",
            "policy",
            "read",
            "manual-change-protocol",
        ])
        .expect("parse policy read");

        let Some(Command::Policy { command: list }) = list.command else {
            panic!("expected policy list command");
        };
        let Some(Command::Policy { command: read }) = read.command else {
            panic!("expected policy read command");
        };
        let list =
            invocation(Command::Policy { command: list }).expect("build policy list invocation");
        let read =
            invocation(Command::Policy { command: read }).expect("build policy read invocation");
        assert_eq!(list.command, "policy.list");
        assert_eq!(read.command, "policy.read");
        assert_eq!(read.arguments["key"], "manual-change-protocol");
    }
}
