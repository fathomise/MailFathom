// Copyright © 2026 Krzysztof Kasprowicz
// Licensed under the GNU Affero General Public License, Version 3. See LICENSE in the project root for license information.
// Project repository: https://github.com/fathomise/MailFathom

// Microsoft.Extensions.AI declares experimental decision types under the same names, and nearly every file here that
// asks a decision also reads that namespace for a chat message. An alias outranks an imported namespace, so these names
// keep meaning MailFathom's own types in every project that compiles this file. It goes when those types give way to the
// library's.
#pragma warning disable IDE0005 // The set is compiled whole into each project, and no project uses every name in it.
global using DecisionAnswer = MailFathom.AI.Decisions.DecisionAnswer;
global using DecisionClientBuilder = MailFathom.AI.Decisions.DecisionClientBuilder;
global using DecisionClientMetadata = MailFathom.AI.Decisions.DecisionClientMetadata;
global using DecisionOptions = MailFathom.AI.Decisions.DecisionOptions;
global using DecisionQuestion = MailFathom.AI.Decisions.DecisionQuestion;
global using DecisionResponse = MailFathom.AI.Decisions.DecisionResponse;
global using DelegatingDecisionClient = MailFathom.AI.Decisions.DelegatingDecisionClient;
global using IDecisionClient = MailFathom.AI.Decisions.IDecisionClient;
