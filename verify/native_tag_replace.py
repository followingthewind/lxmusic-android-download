"""Compile production helper against Android SDK; execute it on host with an
Os.rename adapter backed by ATOMIC_MOVE. This is not an Android device test.
Run: python3 verify/native_tag_replace.py
"""
from pathlib import Path
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1] / 'src'
source = root / 'android/app/src/main/java/cn/toside/music/mobile/utils/TagFileReplace.java'
sdk = Path(os.environ.get('ANDROID_HOME', '/root/android-sdk/sdk'))
android = sorted((sdk / 'platforms').glob('*/android.jar'))[-1]
with tempfile.TemporaryDirectory(prefix='native-tag-') as folder:
    tmp = Path(folder)
    classes = tmp / 'classes'
    classes.mkdir()
    subprocess.run(['javac', '-cp', str(android), '-d', str(classes), str(source)], check=True)
    print('PASS production TagFileReplace compiles against Android SDK', flush=True)
    stub = tmp / 'android/system/Os.java'
    stub.parent.mkdir(parents=True)
    stub.write_text('''package android.system;
import java.nio.file.*;
public final class Os {
  public static boolean fail;
  public static int calls;
  public static void rename(String from, String to) throws Exception {
    calls++;
    if (fail) throw new java.io.IOException("injected rename failure");
    Files.move(Paths.get(from), Paths.get(to), StandardCopyOption.ATOMIC_MOVE,
      StandardCopyOption.REPLACE_EXISTING);
  }
}
''')
    harness = tmp / 'TagFileReplaceTest.java'
    harness.write_text('''package cn.toside.music.mobile.utils;
import android.system.Os;
import java.nio.file.*;
import java.util.Arrays;
public class TagFileReplaceTest {
  static byte[] old = new byte[]{1,2,3,4,5};
  static byte[] fresh = new byte[]{6,7,8,9,10,11};
  static void same(Path p, byte[] expected) throws Exception {
    if (!Arrays.equals(Files.readAllBytes(p), expected)) throw new AssertionError(p);
  }
  static void reject(Path a, Path b) throws Exception {
    try { TagFileReplace.replace(a.toString(), b.toString()); }
    catch (Exception expected) { return; }
    throw new AssertionError("should reject");
  }
  public static void main(String[] args) throws Exception {
    Path dir = Paths.get(args[0]), target = dir.resolve("song.mp3"), tmp = dir.resolve("song.tagtmp");
    Files.write(target, old); Files.write(tmp, fresh);
    Os.fail = true;
    reject(tmp, target); same(target, old); same(tmp, fresh);
    if (Os.calls != 1) throw new AssertionError();
    Os.fail = false;
    TagFileReplace.replace(tmp.toString(), target.toString());
    same(target, fresh);
    if (Files.exists(tmp)) throw new AssertionError();
    Files.write(tmp, fresh);
    int calls = Os.calls;
    reject(target, target);
    Path sub = Files.createDirectory(dir.resolve("other"));
    Path other = sub.resolve("new"); Files.write(other, old);
    reject(other, target); same(other, old); same(target, fresh);
    reject(dir.resolve("missing"), target);
    reject(tmp, dir.resolve("missing")); same(tmp, fresh);
    reject(tmp, sub); same(tmp, fresh);
    if (Os.calls != calls) throw new AssertionError("validation must precede rename");
    System.out.println("PASS production helper on host: rename failure retains both files; success replaces; unsafe paths rejected before syscall");
  }
}
''')
    subprocess.run(['javac', '-d', str(classes), str(stub), str(source), str(harness)], check=True)
    data = tmp / 'data'
    data.mkdir()
    subprocess.run(['java', '-cp', str(classes), 'cn.toside.music.mobile.utils.TagFileReplaceTest', str(data)], check=True)
