// Copyright © 2026 Krzysztof Kasprowicz
// Licensed under the GNU Affero General Public License, Version 3. See LICENSE in the project root for license information.
// Project repository: https://github.com/fathomise/MailFathom

using MailFathom.Infrastructure.Resilience;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Xunit;

namespace MailFathom.Host.UnitTests.Hosting.Startup;

/// <summary>Proves that the host this deployment runs on calls the validation its options register.</summary>
/// <remarks>
/// The options library is a package while the host comes from the shared framework, so the two can disagree about which
/// interface startup validation is published under. Resolving that interface in a test proves the validation and not the
/// call, and a host that found nothing to call would start on the settings it should have refused.
/// </remarks>
public sealed class OptionsValidationStartupTests
{
    [Fact]
    public async Task StartAsync_ContradictoryResilienceSettings_RefusesToStart()
    {
        // Arrange
        var builder = Microsoft.Extensions.Hosting.Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        builder.Configuration.AddInMemoryCollection(
        [
            new("Resilience:EmailDelivery:AttemptTimeout", "00:10:00"),
            new("Resilience:EmailDelivery:TotalTimeout", "00:01:00"),
        ]);
        builder.Services.AddOutboundResiliencePipelines(builder.Configuration.GetSection("Resilience"));

        using var host = builder.Build();

        // Act, Assert
        await Assert.ThrowsAsync<OptionsValidationException>(() => host.StartAsync(TestContext.Current.CancellationToken));
    }
}
