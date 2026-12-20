package importer;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;

/** Imports every CSV file of a folder. */
public final class ImportJob {
    private final CsvImporter importer = new CsvImporter();

    public int run(Path folder) throws IOException {
        int rows = 0;
        try (Stream<Path> files = Files.list(folder)) {
            for (Path file : files.toList()) {
                List<String[]> data = importer.readRows(file.toString());
                rows += data.size();
            }
        }
        return rows;
    }
}
