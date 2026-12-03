package cn.toside.music.mobile.utils;

import java.io.File;
import java.io.IOException;

/** Atomically claims a new download path without opening or replacing an old file. */
final class DownloadFileReserve {
  private DownloadFileReserve() {}

  static boolean reserve(String path) throws IOException {
    File target = new File(path);
    if (!target.isAbsolute() || target.getName().isEmpty()) {
      throw new IOException("Download target must be an absolute file path");
    }
    // File.createNewFile uses exclusive creation. An existing file, directory,
    // or symlink is a conflict, including a file created after JS preflight.
    return target.createNewFile();
  }
}
