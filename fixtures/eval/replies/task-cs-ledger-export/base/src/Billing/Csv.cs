namespace Billing;

public static class Csv
{
    private static readonly char[] Special = { '"', ',', '\n', '\r' };

    public static string Field(string value) =>
        value.IndexOfAny(Special) < 0 ? value : "\"" + value.Replace("\"", "\"\"") + "\"";
}
