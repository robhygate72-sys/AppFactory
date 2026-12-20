# App Factory's Android build worker. It runs on a build server (a droplet that App
# Factory creates when a build is asked for, and deletes when none is waiting).
#
# It asks App Factory for the next build, writes the project's files, builds the APK with
# Gradle inside an Android SDK container, and sends the APK back. It only ever builds the
# project App Factory sends. A native app's build (job["isolated"]) runs the customer's own
# Gradle files, so it gets its own cache and can't reach the cloud's metadata service.
#
# Settings come from the environment (see userData in src/android.js):
#   FACTORY_URL, WORKER_TOKEN, SDK_IMAGE, GRADLE_VERSION
import base64
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile

URL = os.environ["FACTORY_URL"].rstrip("/")
TOKEN = os.environ["WORKER_TOKEN"]
IMAGE = os.environ.get("SDK_IMAGE", "ghcr.io/cirruslabs/android-sdk:35")
GRADLE = os.environ.get("GRADLE_VERSION", "8.10.2")
GRADLE_DIR = "/opt/gradle"
GRADLE_HOME = "/opt/gradle-home"
WORK = "/srv/af-builds"


def call(method, path, data=None, ctype="application/json", timeout=120):
    """One request to App Factory. Returns (status, body bytes)."""
    req = urllib.request.Request(URL + path, data=data, method=method)
    req.add_header("authorization", "Bearer " + TOKEN)
    if data is not None:
        req.add_header("content-type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def note(text):
    print(text, flush=True)
    try:
        call("POST", "/android/worker/note", text.encode("utf-8"), "text/plain", 20)
    except Exception as e:  # a note is never worth stopping for
        print("note not sent: %s" % e, flush=True)


def sh(cmd, timeout, env=None):
    """Runs a command. Returns (ok, everything it printed)."""
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout, env=env)
        return p.returncode == 0, p.stdout.decode("utf-8", "replace")
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"").decode("utf-8", "replace")
        return False, out + "\nStopped: it ran for more than %d minutes." % (timeout // 60)


def prepare():
    note("fetching the Android SDK")
    for attempt in range(3):
        ok, out = sh(["docker", "pull", "-q", IMAGE], 1200)
        if ok:
            break
        time.sleep(15)
    else:
        note("failed: the Android SDK image could not be fetched: " + out[-600:])
        sys.exit(1)
    note("fetching Gradle")
    os.makedirs(GRADLE_DIR, exist_ok=True)
    os.makedirs(GRADLE_HOME, exist_ok=True)
    os.makedirs(WORK, exist_ok=True)
    archive = os.path.join(GRADLE_DIR, "gradle.zip")
    try:
        urllib.request.urlretrieve(os.environ.get("GRADLE_URL") or "https://services.gradle.org/distributions/gradle-%s-bin.zip" % GRADLE, archive)
        with zipfile.ZipFile(archive) as z:
            z.extractall(GRADLE_DIR)
        os.remove(archive)
        os.chmod(os.path.join(GRADLE_DIR, "gradle-" + GRADLE, "bin", "gradle"), 0o755)
    except Exception as e:
        note("failed: Gradle could not be fetched: %s" % e)
        sys.exit(1)


def safe_join(root, rel):
    full = os.path.normpath(os.path.join(root, rel))
    if not full.startswith(root + os.sep):
        raise ValueError("bad path: " + rel)
    return full


def build(job):
    root = os.path.join(WORK, job["id"])
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(root)
    try:
        for rel, text in job["files"].items():
            full = safe_join(root, rel)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "w", encoding="utf-8") as f:
                f.write(text)
        for rel, b64 in job["binary"].items():
            full = safe_join(root, rel)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "wb") as f:
                f.write(base64.b64decode(b64))
        env = dict(os.environ, KS_PASS=job["password"])
        # A native app's build runs the customer's own Gradle files: it gets a Gradle cache of
        # its own (thrown away with the job), so it can't change what later builds download.
        if job.get("isolated"):
            home = ["-e", "GRADLE_USER_HOME=/work/.gradle-home"]
        else:
            home = ["-v", GRADLE_HOME + ":/gradle-home", "-e", "GRADLE_USER_HOME=/gradle-home"]
        cmd = [
            "docker", "run", "--rm", "--security-opt", "no-new-privileges",
            "-v", root + ":/work",
            "-v", GRADLE_DIR + ":/opt/gradle:ro",
        ] + home + [
            "-e", "KS_PASS",
            "-e", "KS_FILE=/work/keystore.p12",
            "-w", "/work",
            IMAGE,
            "/opt/gradle/gradle-%s/bin/gradle" % GRADLE, "--no-daemon", "--console=plain"] + [str(x) for x in job.get("args", [])] + [job["task"]]
        ok, out = sh(cmd, int(job.get("minutes", 15)) * 60, env)
        apk = safe_join(root, job["output"])
        if ok and os.path.isfile(apk):
            with open(apk, "rb") as f:
                data = f.read()
            status, body = call("POST", "/android/worker/jobs/%s/apk" % job["id"], data, "application/vnd.android.package-archive", 300)
            if status != 200:
                ok, out = False, out + "\nApp Factory refused the APK: %s %s" % (status, body[:300].decode("utf-8", "replace"))
        elif ok:
            ok, out = False, out + "\nGradle finished but %s is missing." % job["output"]
        call("POST", "/android/worker/jobs/%s/done" % job["id"], json.dumps({"ok": ok, "log": out[-12000:]}).encode("utf-8"))
        print("%s: %s" % (job["id"], "built" if ok else "failed"), flush=True)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def main():
    prepare()
    refused = 0
    while True:
        try:
            status, body = call("GET", "/android/worker/next")
        except Exception as e:
            print("App Factory not reached: %s" % e, flush=True)
            time.sleep(10)
            continue
        if status in (401, 403, 410):
            # This build server has been retired; App Factory deletes it.
            refused += 1
            if refused >= 5:
                return
            time.sleep(5)
            continue
        refused = 0
        if status == 200:
            try:
                build(json.loads(body))
            except Exception as e:
                print("build error: %s" % e, flush=True)
                try:
                    job_id = json.loads(body).get("id")
                    call("POST", "/android/worker/jobs/%s/done" % job_id, json.dumps({"ok": False, "log": "The build server hit an error: %s" % e}).encode("utf-8"))
                except Exception:
                    pass
            continue
        time.sleep(4)


if __name__ == "__main__":
    main()
