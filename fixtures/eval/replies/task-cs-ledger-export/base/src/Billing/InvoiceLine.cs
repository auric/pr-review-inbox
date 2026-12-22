namespace Billing;

public sealed record InvoiceLine(string Description, decimal Quantity, decimal UnitPrice);
