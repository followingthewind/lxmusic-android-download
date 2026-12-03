"""Compile the production exclusive allocator and test real host filesystem races.
This verifies File.createNewFile semantics, not Android storage permissions.
"""
from pathlib import Path
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1] / 'src'
source = root / 'android/app/src/main/java/cn/toside/music/mobile/utils/DownloadFileReserve.java'
sdk = Path(os.environ.get('ANDROID_HOME', '/root/android-sdk/sdk'))
android = sorted((sdk / 'platforms').glob('*/android.jar'))[-1]
with tempfile.TemporaryDirectory(prefix='native-download-reserve-') as folder:
    tmp = Path(folder)
    classes = tmp / 'classes'
    classes.mkdir()
    subprocess.run(['javac', '-cp', str(android), '-d', str(classes), str(source)], check=True)
    harness = tmp / 'DownloadFileReserveTest.java'
    harness.write_text('''package cn.toside.music.mobile.utils;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
public class DownloadFileReserveTest {
  public static void main(String[] args) throws Exception {
    Path dir = Paths.get(args[0]), file = dir.resolve("song.mp3");
    byte[] existing = new byte[]{1,2,3,4};
    Files.write(file, existing);
    if (DownloadFileReserve.reserve(file.toString())) throw new AssertionError("existing claimed");
    if (!Arrays.equals(Files.readAllBytes(file), existing)) throw new AssertionError("existing changed");
    Path link = dir.resolve("link.mp3"), missing = dir.resolve("missing.mp3");
    Files.createSymbolicLink(link, missing);
    if (DownloadFileReserve.reserve(link.toString())) throw new AssertionError("symlink claimed");
    if (Files.exists(missing)) throw new AssertionError("symlink followed");
    if (DownloadFileReserve.reserve(dir.toString())) throw new AssertionError("directory claimed");
    try { DownloadFileReserve.reserve("relative.mp3"); throw new AssertionError("relative claimed"); }
    catch (java.io.IOException expected) {}
    Path race = dir.resolve("raced.mp3");
    ExecutorService pool = Executors.newFixedThreadPool(12);
    CountDownLatch start = new CountDownLatch(1);
    AtomicInteger wins = new AtomicInteger();
    List<Future<?>> results = new ArrayList<>();
    for (int i=0;i<24;i++) results.add(pool.submit(() -> {
      try { start.await(); if (DownloadFileReserve.reserve(race.toString())) wins.incrementAndGet(); }
      catch (Exception e) { throw new RuntimeException(e); }
    }));
    start.countDown();
    for (Future<?> result: results) result.get();
    pool.shutdown();
    if (wins.get()!=1) throw new AssertionError("exclusive creation winners="+wins);
    if (Files.size(race)!=0) throw new AssertionError("reservation must be empty");
    System.out.println("PASS native exclusive allocator: existing file/dir/symlink untouched, relative path rejected, 24-way race has exactly one owner");
  }
}
''')
    subprocess.run(['javac', '-d', str(classes), str(source), str(harness)], check=True)
    data = tmp / 'data'
    data.mkdir()
    subprocess.run(['java', '-cp', str(classes), 'cn.toside.music.mobile.utils.DownloadFileReserveTest', str(data)], check=True)
    print('PASS production DownloadFileReserve compiles against Android SDK')
