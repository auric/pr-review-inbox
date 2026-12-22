using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Billing;

public static class InvoiceExport
{
    public static string ToCsv(IReadOnlyList<InvoiceLine> lines)
    {
        var text = new StringBuilder("description,quantity\n");
        foreach (var line in lines)
        {
            text.Append(Csv.Field(line.Description)).Append(',');
            text.Append(line.Quantity.ToString(CultureInfo.InvariantCulture)).Append('\n');
        }
        return text.ToString();
    }
}
