namespace Shop.Checkout;

public enum OrderStatus { Open, Paid }

public sealed class Order(int id, string email)
{
    public int Id { get; } = id;
    public string Email { get; } = email;
    public OrderStatus Status { get; set; } = OrderStatus.Open;
}
