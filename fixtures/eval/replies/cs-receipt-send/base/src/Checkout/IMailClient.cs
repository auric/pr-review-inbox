using System;
using System.Threading.Tasks;

namespace Shop.Checkout;

public interface IMailClient
{
    // Fails with MailException when the mail server refuses the message.
    Task SendAsync(string to, string subject, string body);
}

public sealed class MailException(string message) : Exception(message);
