# Step 5 read-only Orca workers

This opt-in Step Code 0.1.9 extension uses an existing Windows StepThesis login to answer one question about one explicitly selected workspace file. Orca still owns worker admission, cancellation and delivery. Start a fresh worker for each task.

## Configure a dedicated developer profile

Use an Orca build that supports Step Code workers under the agent ID `step`. Configure Step Code in a separate Orca profile. Set these variables in that agent's environment using absolute paths.

| Variable                       | Value                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `ORCA_STEPTHESIS_PYTHON`       | Python executable used for the local StepThesis skill                                                                            |
| `ORCA_STEPTHESIS_ASK`          | Existing `stepthesis/scripts/ask.py`                                                                                             |
| `ORCA_STEPTHESIS_CLI`          | Orca CLI executable for the developer host, if Orca does not supply an absolute `ORCA_CLI_COMMAND`                               |
| `ORCA_STEPTHESIS_CLI_ENTRY`    | For a headless development build, the built CLI JavaScript entry. Set `ORCA_STEPTHESIS_CLI` to the Node executable in this case. |
| `STEP_CODING_AGENT_DIR`        | The dedicated profile's `agent` directory                                                                                        |
| `STEPCODE_AUTH_PATH`           | An unused auth file path inside the dedicated profile                                                                            |
| `STEPCODE_LEGACY_AUTH_PATH`    | An unused legacy auth file path inside the dedicated profile                                                                     |
| `STEPCODE_DISABLE_PI_SERVICES` | `1`                                                                                                                              |
| `STEPCODE_DISABLE_TELEMETRY`   | `1`                                                                                                                              |
| `STEP_AUTO_RESUME`             | `0`                                                                                                                              |

Use a clean Step configuration with no MCP servers and disable retries in its `config.toml`.

```toml
theme = "step-blue"
defaultProjectTrust = "never"

[retry]
enabled = false
maxRetries = 0
rateLimitMaxRetries = 0

[retry.provider]
maxRetries = 0

[mcp_import]
reviewed = [".claude", ".codex"]
```

Set these Step Code arguments, substituting your absolute extension path.

```text
--provider stepthesis-readonly --model step-5 --models stepthesis-readonly/step-5 --no-approve --no-skills --no-context-files --no-prompt-templates --no-extensions --no-session --no-tools -e 'C:/path/to/orca/examples/stepthesis-readonly/worker.mjs'
```

The extension registers a native custom Chat Completions provider with its own authenticated loopback listener on each startup. The listener calls the existing `ask.py`, which loads the named Windows credential and uses its configured endpoint. The provider's random loopback token stays in memory. The StepThesis Key stays in the Python process.

If the Windows agent environment uses an HTTP proxy, append `127.0.0.1,localhost` to its comma-separated `NO_PROXY` value so Step Code reaches the listener directly. For example, extend `internal.example` to `internal.example,127.0.0.1,localhost`. Set `NO_PROXY` to `127.0.0.1,localhost` if it is empty.

## Start a task

Pass this task format to `orca orchestration worker-start --agent step --spec ...` from an eligible chat.

```text
stepthesis-read {"file":"notes/protocol.txt","question":"What sample size does the protocol specify?"}
```

To pass the JSON through Windows PowerShell without changing its quotes, save the line as a UTF-8 file. Use `orca orchestration task-create --spec-file ./approved-task.txt --json` and pass the returned task ID to `orca orchestration worker-start --task <task-id> --agent step --worktree current`.

The worker reads the authorized Orca brief and accepts one relative, non-hidden UTF-8 file up to 32 KiB. Use forward slashes in the relative path. The request to StepThesis contains the question, the relative file name and its text. The worker uses the brief's task and dispatch IDs for its completion report. It reports an invalid or unreadable file as a failed task before calling StepThesis.
