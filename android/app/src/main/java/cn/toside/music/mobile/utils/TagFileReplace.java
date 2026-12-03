package cn.toside.music.mobile.utils;

import android.system.Os;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;

/** Only for completed tag files next to their existing target; no copy fallback. */
final class TagFileReplace {
  private TagFileReplace() {}

  static void replace(String temporaryPath, String targetPath) throws Exception {
    File source = new File(temporaryPath).getCanonicalFile();
    File target = new File(targetPath).getCanonicalFile();
    if (source.equals(target) || !source.isFile() || !target.isFile()
        || !source.getParentFile().equals(target.getParentFile())) {
      throw new IOException("Tag replacement requires distinct regular files in the same directory");
    }
    // Flush the completed new file before committing. Failure leaves both files.
    try (RandomAccessFile file = new RandomAccessFile(source, "rw")) {
      file.getFD().sync();
    }
    // Android's syscall wrapper: failure throws without copying/truncating either
    // file. Do not add fallbacks or fallible work after this commit point.
    Os.rename(source.getPath(), target.getPath());
  }
}
