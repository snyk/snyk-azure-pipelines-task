import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { TaskMockRunner } from 'azure-pipelines-task-lib/mock-run';
import {
  assertSnykTestHtmlReport,
  assertSnykTestJsonReport,
  COMPILED_TASK_JS,
  installFakeSnykBinaries,
  loadSnykToken,
  maybeCopyArtifactsThenRemoveTempDir,
  readSnykInvocations,
  REPO_ROOT_FOR_SNYK_TEST,
} from './integration-helpers';

// You can run this integration test locally by setting the TEST_SNYK_TOKEN environment variable.
// Example when using 1Password:
// TEST_SNYK_TOKEN="op://<Vault>/API Credentials/credential" op run -- npm run test:integration

describe('Snyk Task E2E', () => {
  let tempDir: string;
  const savedEnv: Record<string, string | undefined> = {};
  const envKeysToRestore: string[] = [];

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snyk-integration-'));

    const keysToSave = [
      'AGENT_TEMPDIRECTORY',
      ...Object.keys(process.env).filter(
        (k) =>
          k.startsWith('INPUT_') ||
          k.startsWith('ENDPOINT_') ||
          k.startsWith('SECRET_'),
      ),
    ];
    for (const key of keysToSave) {
      savedEnv[key] = process.env[key];
      envKeysToRestore.push(key);
    }

    process.env['AGENT_TEMPDIRECTORY'] = tempDir;
  });

  afterEach(() => {
    for (const key of envKeysToRestore) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    envKeysToRestore.length = 0;

    maybeCopyArtifactsThenRemoveTempDir(tempDir);

    Object.keys(require.cache)
      .filter(
        (k) =>
          k.includes('dist/index') || k.includes('azure-pipelines-task-lib'),
      )
      .forEach((k) => delete require.cache[k]);
  });

  it('runs snyk test end-to-end with expected JSON and HTML reports', async () => {
    const snykToken = loadSnykToken();
    const taskPath = COMPILED_TASK_JS;
    const projectRoot = REPO_ROOT_FOR_SNYK_TEST;
    const pkg = JSON.parse(
      fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'),
    ) as { name?: string };
    expect(typeof pkg.name).toBe('string');

    const tmr = new TaskMockRunner(taskPath);
    tmr.setInput('serviceConnectionEndpoint', 'SnykConnection');
    tmr.setInput('failOnIssues', 'true');
    tmr.setInput('monitorWhen', 'never');

    process.env['ENDPOINT_URL_SnykConnection'] = 'https://api.snyk.io';
    process.env['ENDPOINT_AUTH_SnykConnection'] = JSON.stringify({
      parameters: { apitoken: snykToken },
      scheme: 'Token',
    });

    const apTask = await import('azure-pipelines-task-lib/task');
    const setResultSpy = jest.spyOn(apTask, 'setResult');
    try {
      tmr.run(true);
      const task = require(taskPath);
      await task.runPromise;

      const files = fs.readdirSync(tempDir);
      const jsonReport = files.find(
        (f) => f.startsWith('report-') && f.endsWith('.json'),
      );
      expect(jsonReport).toBeDefined();
      const content = fs.readFileSync(
        path.join(tempDir, jsonReport as string),
        'utf8',
      );
      assertSnykTestJsonReport(content);

      const htmlReport = (jsonReport as string).replace(/\.json$/i, '.html');
      expect(fs.existsSync(path.join(tempDir, htmlReport))).toBe(true);
      const html = fs.readFileSync(path.join(tempDir, htmlReport), 'utf8');
      assertSnykTestHtmlReport(html);

      expect(setResultSpy).toHaveBeenCalledWith(
        apTask.TaskResult.Succeeded,
        'Snyk Scan completed',
      );
    } finally {
      setResultSpy.mockRestore();
    }
  }, 120_000);

  describe('monitor decision is visible in the task log', () => {
    const NO_ISSUES_REPORT = JSON.stringify({ ok: true, vulnerabilities: [] });
    const HIGH_ISSUE_REPORT = JSON.stringify({
      ok: false,
      vulnerabilities: [{ severity: 'high' }],
    });
    const SUCCEEDED =
      '##vso[task.complete result=Succeeded;]Snyk Scan completed';
    const FAILED_ON_ISSUES =
      '##vso[task.complete result=Failed;]failing task because `snyk test` found issues';

    function runTaskWithFakeSnyk(params: {
      inputs: Record<string, string>;
      snykTestExitCode: number;
      snykTestJsonReport: string;
    }) {
      const { invocationsLogPath } = installFakeSnykBinaries(
        tempDir,
        params.snykTestExitCode,
        params.snykTestJsonReport,
      );
      // Earlier tests leave task inputs and service connections in process.env.
      const env: Record<string, string | undefined> = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(INPUT|ENDPOINT|SECRET)_/.test(key),
        ),
      );
      env['INPUT_AUTHTOKEN'] = 'fake-token-for-tests';
      for (const [name, value] of Object.entries(params.inputs)) {
        env[`INPUT_${name.toUpperCase()}`] = value;
      }
      // A separate process, because azure-pipelines-task-lib keeps
      // module-level state that cannot be reloaded within one Jest worker.
      const taskProcess = spawnSync(process.execPath, [COMPILED_TASK_JS], {
        env,
        encoding: 'utf8',
      });
      return {
        log: taskProcess.stdout,
        monitorInvocations: readSnykInvocations(invocationsLogPath).filter(
          (cmd) => cmd.startsWith('monitor'),
        ),
      };
    }

    it('says monitor was skipped because monitorWhen is never', () => {
      const result = runTaskWithFakeSnyk({
        inputs: { failOnIssues: 'true', monitorWhen: 'never' },
        snykTestExitCode: 0,
        snykTestJsonReport: NO_ISSUES_REPORT,
      });

      expect(result.log).toContain("Resolved monitorWhen: 'never'");
      expect(result.log).toContain(
        "Skipping snyk monitor: monitorWhen is 'never' (snyk test exit code: 0)",
      );
      expect(result.monitorInvocations).toEqual([]);
      expect(result.log).toContain(SUCCEEDED);
    });

    it('says monitor was skipped because monitorWhen is noIssuesFound and the test found issues', () => {
      const result = runTaskWithFakeSnyk({
        inputs: { failOnIssues: 'true', monitorWhen: 'noIssuesFound' },
        snykTestExitCode: 1,
        snykTestJsonReport: HIGH_ISSUE_REPORT,
      });

      expect(result.log).toContain("Resolved monitorWhen: 'noIssuesFound'");
      expect(result.log).toContain(
        "Skipping snyk monitor: monitorWhen is 'noIssuesFound' and snyk test did not pass (snyk test exit code: 1)",
      );
      expect(result.monitorInvocations).toEqual([]);
      expect(result.log).toContain(FAILED_ON_ISSUES);
    });

    it('says monitor was skipped because Snyk Code publishes via --report', () => {
      const result = runTaskWithFakeSnyk({
        inputs: {
          failOnIssues: 'true',
          testType: 'code',
          monitorWhen: 'always',
        },
        snykTestExitCode: 0,
        snykTestJsonReport: NO_ISSUES_REPORT,
      });

      expect(result.log).toContain("Resolved monitorWhen: 'never'");
      expect(result.log).toContain(
        'Skipping snyk monitor: Snyk Code publishes results using --report instead',
      );
      expect(result.monitorInvocations).toEqual([]);
      expect(result.log).toContain(SUCCEEDED);
    });

    it('shows the resolved monitorWhen and runs monitor without a skip message when monitorWhen is always', () => {
      const result = runTaskWithFakeSnyk({
        inputs: { failOnIssues: 'true', monitorWhen: 'always' },
        snykTestExitCode: 1,
        snykTestJsonReport: HIGH_ISSUE_REPORT,
      });

      expect(result.log).toContain("Resolved monitorWhen: 'always'");
      expect(result.log).not.toContain('Skipping snyk monitor');
      expect(result.monitorInvocations).toHaveLength(1);
      expect(result.log).toContain(FAILED_ON_ISSUES);
    });
  });
});
