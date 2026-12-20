using System.IO;

namespace Shop.Import;

public static class CsvStats
{
    public static string ReadHeader(string path)
    {
        using (var reader = new StreamReader(path))
        {
            return reader.ReadLine() ?? "";
        }
    }
}
