using System;

namespace Shop.Checkout;

public sealed class CheckoutService
{
    private readonly IMailClient _mail;
    private readonly Action<string> _log;

    public CheckoutService(IMailClient mail, Action<string> log)
    {
        _mail = mail;
        _log = log;
    }

    public void CompleteOrder(Order order)
    {
        order.Status = OrderStatus.Paid;
        _log($"Order {order.Id} paid.");
    }
}
